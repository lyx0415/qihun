import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function openSetup(page: Page, name: string) {
  await page.goto('/#library')
  await page.locator('.game-card').filter({ hasText: name }).click()
  await page.getByRole('dialog').getByRole('button', { name: '同屏对弈' }).click()
}

test('另一页修改偏好后仍可继续刚保存的棋局', async ({ page, context }) => {
  const settings = await context.newPage()
  await settings.goto('/#settings')
  const coordinates = settings.getByRole('checkbox', { name: '棋盘坐标' })
  await expect(coordinates).toBeVisible()
  await openSetup(page, '五子棋')
  await page.getByRole('button', { name: '开始对弈' }).click()
  await page.locator('[data-cell="112"]').click()
  await expect(page.locator('.move-row')).toHaveCount(1)
  await coordinates.check()
  await expect(coordinates).toBeChecked()
  await page.reload()
  await expect(page.locator('.move-row')).toHaveCount(1)
  await settings.reload()
  await expect(coordinates).toBeChecked()
})

test('两页并行开不同棋种可分别恢复，同一局的并发落子只接受一步', async ({ page, context }) => {
  const other = await context.newPage()
  await Promise.all([openSetup(page, '五子棋'), openSetup(other, '中国象棋')])
  await Promise.all([page, other].map(tab => tab.getByRole('button', { name: '开始对弈' }).click()))
  for (const tab of [page, other]) await expect(tab.locator('.board')).toBeVisible()
  await Promise.all([page.reload(), other.reload()])
  for (const tab of [page, other]) await expect(tab.locator('.board')).toBeVisible()
  await other.goto(page.url())
  await expect(other.locator('.board')).toBeVisible()
  await Promise.all([page.locator('[data-cell="110"]').click(), other.locator('[data-cell="111"]').click()])
  for (const tab of [page, other]) await expect(tab.locator('.move-row')).toHaveCount(1)
  const warnings = await Promise.all([page, other].map(tab => tab.locator('.storage-error').count()))
  expect(warnings[0] + warnings[1]).toBe(1)
  await page.reload()
  await expect(page.locator('.move-row')).toHaveCount(1)
})

test('单项偏好损坏时仍能读取已保存的棋局', async ({ page }) => {
  await openSetup(page, '五子棋')
  await page.getByRole('button', { name: '开始对弈' }).click()
  await page.locator('[data-cell="112"]').click()
  await expect(page.locator('.move-row')).toHaveCount(1)
  await page.evaluate(() => localStorage.setItem('qihun.setting.v1.volume', '{'))
  await page.reload()
  await expect(page.locator('.move-row')).toHaveCount(1)
  await page.locator('[data-cell="113"]').click()
  await expect(page.locator('.move-row')).toHaveCount(2)
  await page.reload()
  await expect(page.locator('.move-row')).toHaveCount(2)
})

for (const cards of [false, true]) {
  test((cards ? '牌谱' : '棋谱') + '异常时显示首个断点并保留原记录', async ({ page }) => {
    await page.addInitScript(isCard => {
      if (localStorage.getItem('qihun.local.v1')) return
      const board = { id: 'broken', game: 'gomoku', moves: [{ type: 'play', to: 1 }, { type: 'play', to: 1 }],
        mode: 'local', level: 'medium', human: 0, variant: '测试', started: new Date().toISOString() }
      const card = { id: 'broken', seed: 'test', rules: '测试', mode: 'local', options: { game: 'landlord', mustBeat: false },
        actions: [{ type: 'bid', value: 3 }, { type: 'pass' }] }
      localStorage.setItem('qihun.local.v1', JSON.stringify({ version: 1, current: 'guest', profiles: [{
        id: 'guest', name: '访客棋手', history: [], active: isCard ? {} : { gomoku: board }, cards: isCard ? { landlord: card } : {},
      }] }))
    }, cards)
    await page.goto(cards ? '/#table/landlord/broken' : '/#play/gomoku/broken')
    await expect(page.getByRole('alert')).toContainText('第 2 步')
    await expect(page.locator('.move-row')).toHaveCount(1)
    await expect(page.getByRole('button', { name: cards ? '我已接手' : '悔棋' })).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('alert')).toContainText('第 2 步')
    await page.goto('/#history')
    await page.getByRole('button', { name: '导出记录' }).click()
    const archive = JSON.parse(await page.getByLabel('对局 JSON').inputValue())
    const actions = cards ? archive.cards.landlord.actions : archive.active.gomoku.moves
    expect(actions).toHaveLength(2)
    expect(actions[1]).toEqual(cards ? { type: 'pass' } : { type: 'play', to: 1 })
  })
}
