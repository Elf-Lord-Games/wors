import { test, expect } from '@playwright/test';

// Two programs started at the same moment used to get the same pid: the kernel read the
// pid counter and wrote it back in separate transactions. The second process then replaced
// the first in the process table, and the window manager ignored its window.
test('processes spawned at the same moment get different pids', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('#wors-desktop')).toBeVisible({ timeout: 30000 });

  const spawned = await page.evaluate(() => Promise.all(Array.from({ length: 20 }, (_, i) =>
    fetch('sys/proc', { method: 'POST', body: JSON.stringify({ name: `worker ${i}`, entry: 'apps/notepad/index.html', headless: true }) })
      .then(async (r) => ({ status: r.status, pid: (await r.json()).pid })))));
  expect(spawned.map((s) => s.status)).toEqual(Array(20).fill(201));
  const pids = spawned.map((s) => s.pid);
  expect(new Set(pids).size).toBe(20);

  const table = await page.evaluate(async () => (await (await fetch('sys/proc')).json()).map((p) => p.pid));
  for (const pid of pids) expect(table).toContain(pid);
});
