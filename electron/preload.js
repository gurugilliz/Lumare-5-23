const { contextBridge } = require("electron");

// Expose a minimal API to the renderer
contextBridge.exposeInMainWorld("lumare", {
  platform: process.platform,
  isDesktop: true,
});
