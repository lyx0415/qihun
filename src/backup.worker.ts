import { readBackup } from './backup'

self.onmessage = async (event: MessageEvent<File>) => {
  try {
    self.postMessage({ backup: readBackup(await event.data.text()) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '读取文件失败' })
  }
}
