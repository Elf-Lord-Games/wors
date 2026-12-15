// Loaded as a module by probe.js: as a <script type=module> and by import().
// Top-level await, as runtime/dist/browser.js uses.
await Promise.resolve();
export const answer = 42;
if (window.__probeModule && !import.meta.url.includes('?dynamic')) window.__probeModule('module script with top-level await and import.meta');
