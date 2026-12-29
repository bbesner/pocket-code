// Jarvis control that nothing uses ends, and the message box says why until the notice is closed.
//
// The same check as test/desk-live-browser.mjs, on a server whose unused time is seconds: that run would end control in
// the middle of the strip's steps, so it is a script of its own (the live browser list takes one script per step).
process.env.POCKET_DESK_IDLE_MS ||= '2500';
await import('./desk-live-browser.mjs');
