import type { AppData } from './store'

const storeName = 'archive'
type Profile = AppData['profiles'][number]
const fields = ['active', 'history', 'cards', 'cardHistory'] as const
type Snapshot = { revision: number; data: AppData }
export type WebArchive = { db: IDBDatabase; snapshot?: Snapshot }

function profileKey(id: string, field: typeof fields[number]) {
  return JSON.stringify([id, field])
}

export function openWebArchive(): Promise<WebArchive> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('qihun.archive', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve({ db: request.result })
  })
}

// Active games and finished histories have separate records. An ordinary move only writes its active collection.
function writeChanges(store: IDBObjectStore, prior: AppData | undefined, next: AppData) {
  if (prior?.current !== next.current) store.put(next.current, 'current')
  if (prior?.settings !== next.settings) store.put(next.settings, 'settings')
  const roster = next.profiles.map(({ id, name }) => ({ id, name }))
  if (!prior || roster.length !== prior.profiles.length || roster.some(({ id, name }, i) =>
    id !== prior.profiles[i].id || name !== prior.profiles[i].name)) store.put(roster, 'profiles')
  for (const profile of next.profiles) {
    const old = prior?.profiles.find(item => item.id === profile.id)
    if (old === profile) continue
    for (const field of fields) {
      if (old?.[field] === profile[field]) continue
      const key = profileKey(profile.id, field)
      if (profile[field] === undefined) store.delete(key)
      else store.put(profile[field], key)
    }
  }
}

function readRecords(keys: IDBValidKey[], values: unknown[]): AppData {
  const records = new Map(keys.map((key, index) => [key, values[index]]))
  const roster = records.get('profiles') as Pick<Profile, 'id' | 'name'>[]
  const profiles = roster.map(player => ({
    ...player, ...Object.fromEntries(fields.map(field => [field, records.get(profileKey(player.id, field))])),
  }) as Profile)
  return { version: 1, profiles, current: records.get('current') as string, settings: records.get('settings') as AppData['settings'] }
}

export function editWebArchive(archive: WebArchive, readLegacy: () => AppData, edit: (data: AppData) => AppData): Promise<AppData> {
  return new Promise((resolve, reject) => {
    const tx = archive.db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    const generation = store.get('revision')
    let snapshot: Snapshot
    let failure: unknown
    function apply(revision: number, prior: AppData) {
      const data = edit(prior)
      if (!revision || data !== prior) {
        writeChanges(store, revision ? prior : undefined, data)
        store.put(++revision, 'revision')
      }
      snapshot = { revision, data }
    }
    function abort(error: unknown) {
      failure = error
      tx.abort()
    }
    generation.onsuccess = () => {
      try {
        const revision: number = generation.result ?? 0
        if (!revision) apply(0, readLegacy())
        else if (archive.snapshot?.revision === revision) apply(revision, archive.snapshot.data)
        else {
          const keys = store.getAllKeys()
          const values = store.getAll()
          values.onsuccess = () => {
            try { apply(revision, readRecords(keys.result, values.result)) } catch (error) { abort(error) }
          }
        }
      } catch (error) { abort(error) }
    }
    tx.oncomplete = () => {
      archive.snapshot = snapshot
      resolve(snapshot.data)
    }
    tx.onabort = () => reject(failure ?? tx.error)
  })
}
