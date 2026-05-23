const { app, BrowserWindow, Tray, Menu, nativeImage, dialog } = require("electron");
const path = require("path");
const { spawn } = require("child_process");
const http = require("http");

// ─── Config ───────────────────────────────────────────────────────────────────
const BACKEND_PORT = 8000;
const FRONTEND_PORT = 3000;
const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;

// When packaged, resources are in process.resourcesPath; in dev, relative to __dirname
const IS_PACKAGED = app.isPackaged;
const RESOURCES = IS_PACKAGED ? process.resourcesPath : path.resolve(__dirname, "..");
const ROOT_DIR = IS_PACKAGED ? RESOURCES : path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(RESOURCES, "frontend");

let mainWindow = null;
let tray = null;
let backendProcess = null;
let frontendProcess = null;
let isQuitting = false;

// ─── Server management ───────────────────────────────────────────────────────

function findPython() {
  if (IS_PACKAGED) {
    // Use bundled Python runtime
    const bundled = path.join(RESOURCES, "runtimes", "python", "python.exe");
    if (require("fs").existsSync(bundled)) return bundled;
  }
  // Fallback to system Python
  const candidates = [
    "python",
    "python3",
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python312", "python.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python311", "python.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python310", "python.exe"),
  ];
  return candidates[0];
}

function findNode() {
  if (IS_PACKAGED) {
    const bundled = path.join(RESOURCES, "runtimes", "node", "node.exe");
    if (require("fs").existsSync(bundled)) return path.join(RESOURCES, "runtimes", "node");
  }
  return null; // Use system node
}

function findNpm() {
  if (IS_PACKAGED) {
    const bundled = path.join(RESOURCES, "runtimes", "node", "npm.cmd");
    if (require("fs").existsSync(bundled)) return bundled;
  }
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function startBackend() {
  return new Promise((resolve) => {
    const python = findPython();
    console.log(`[Lumare] Starting backend with ${python}...`);

    // Build env with bundled Python paths if packaged
    const backendEnv = { ...process.env, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" };
    if (IS_PACKAGED) {
      const pythonDir = path.dirname(python);
      backendEnv.PATH = `${pythonDir};${path.join(pythonDir, "Scripts")};${backendEnv.PATH || ""}`;
      // Load .env from resources
      const envFile = path.join(RESOURCES, ".env");
      if (require("fs").existsSync(envFile)) {
        const envContent = require("fs").readFileSync(envFile, "utf8");
        for (const line of envContent.split("\n")) {
          const match = line.match(/^([^#=]+)=(.*)$/);
          if (match) backendEnv[match[1].trim()] = match[2].trim();
        }
      }
    }

    backendProcess = spawn(python, ["-m", "uvicorn", "backend.api.app:app", "--port", String(BACKEND_PORT)], {
      cwd: ROOT_DIR,
      env: backendEnv,
      stdio: ["ignore", "pipe", "pipe"],
      shell: true,
    });

    backendProcess.stdout.on("data", (data) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[Backend] ${msg}`);
      if (msg.includes("Uvicorn running") || msg.includes("Application startup complete")) {
        resolve(true);
      }
    });

    backendProcess.stderr.on("data", (data) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[Backend] ${msg}`);
      if (msg.includes("Uvicorn running") || msg.includes("Application startup complete")) {
        resolve(true);
      }
    });

    backendProcess.on("error", (err) => {
      console.error(`[Lumare] Backend failed to start: ${err.message}`);
      resolve(false);
    });

    backendProcess.on("exit", (code) => {
      console.log(`[Lumare] Backend exited with code ${code}`);
      backendProcess = null;
    });

    // Timeout fallback — resolve after 15s even if we didn't see the ready message
    setTimeout(() => resolve(true), 15000);
  });
}

function startFrontend() {
  return new Promise((resolve) => {
    console.log("[Lumare] Starting frontend...");

    const npmCmd = findNpm();
    const frontendEnv = { ...process.env };

    // If packaged, add bundled node to PATH
    const nodeDir = findNode();
    if (nodeDir) {
      frontendEnv.PATH = `${nodeDir};${frontendEnv.PATH || ""}`;
    }

    frontendProcess = spawn(npmCmd, ["run", "dev"], {
      cwd: FRONTEND_DIR,
      env: frontendEnv,
      stdio: ["ignore", "pipe", "pipe"],
      shell: true,
    });

    frontendProcess.stdout.on("data", (data) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[Frontend] ${msg}`);
      if (msg.includes("Ready") || msg.includes("ready") || msg.includes("localhost:3000")) {
        resolve(true);
      }
    });

    frontendProcess.stderr.on("data", (data) => {
      const msg = data.toString().trim();
      if (msg) console.log(`[Frontend] ${msg}`);
    });

    frontendProcess.on("error", (err) => {
      console.error(`[Lumare] Frontend failed to start: ${err.message}`);
      resolve(false);
    });

    frontendProcess.on("exit", (code) => {
      console.log(`[Lumare] Frontend exited with code ${code}`);
      frontendProcess = null;
    });

    // Timeout fallback
    setTimeout(() => resolve(true), 20000);
  });
}

function waitForServer(url, maxRetries = 90, interval = 2000) {
  return new Promise((resolve) => {
    let attempts = 0;
    const check = () => {
      http.get(url, (res) => {
        // Any HTTP response means the server is up
        if (res.statusCode >= 200 && res.statusCode < 500) {
          resolve(true);
        } else {
          retry();
        }
      }).on("error", () => {
        retry();
      });
    };
    const retry = () => {
      attempts++;
      if (attempts >= maxRetries) {
        resolve(false);
      } else {
        setTimeout(check, interval);
      }
    };
    check();
  });
}

// ─── Window ──────────────────────────────────────────────────────────────────

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 600,
    title: "Lumare",
    backgroundColor: "#080808",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  // Remove default menu bar
  mainWindow.setMenuBarVisibility(false);

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // Minimize to tray instead of closing
  mainWindow.on("close", (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// ─── Tray ────────────────────────────────────────────────────────────────────

function createTray() {
  // Use the real icon file if it exists, otherwise fallback to generated
  const icoPath = path.join(__dirname, "icon.ico");
  let icon;
  if (require("fs").existsSync(icoPath)) {
    icon = nativeImage.createFromPath(icoPath);
  } else {
    icon = nativeImage.createFromBuffer(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKklEQVR42mNkYPj/n4EIwMjIyECUAUQbMGoA0QaMGkC0AaMGEG3AqAEAhQkEEXftMJYAAAAASUVORK5CYII=",
        "base64"
      )
    );
  }

  tray = new Tray(icon);
  tray.setToolTip("Lumare — Capital Intelligence");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open Lumare",
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: "separator" },
    {
      label: "Restart Servers",
      click: async () => {
        killServers();
        await startServers();
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);

  tray.on("double-click", () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ─── Server lifecycle ────────────────────────────────────────────────────────

async function startServers() {
  await startBackend();
  await startFrontend();

  console.log("[Lumare] Waiting for frontend to be ready...");
  const ready = await waitForServer(FRONTEND_URL);

  if (!ready) {
    console.error("[Lumare] Frontend did not respond in time, loading anyway...");
    // Don't show error — just try loading, the server may still be starting
  }

  return true;
}

function killProcess(proc) {
  if (!proc) return;
  try {
    if (process.platform === "win32") {
      // On Windows, kill the process tree
      spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { shell: true });
    } else {
      proc.kill("SIGTERM");
    }
  } catch {
    // Already dead
  }
}

function killServers() {
  killProcess(backendProcess);
  killProcess(frontendProcess);
  backendProcess = null;
  frontendProcess = null;
}

// ─── App lifecycle ───────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  createWindow();
  createTray();

  // Show loading state
  mainWindow.loadURL(`data:text/html,
    <html>
      <body style="background:#080808;color:#fff;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;flex-direction:column">
        <div style="font-size:24px;font-weight:700;letter-spacing:0.1em;margin-bottom:16px;color:#3b82f6">LUMARE</div>
        <div id="status" style="font-size:13px;color:#555">Starting servers...</div>
        <div style="margin-top:24px;width:200px;height:2px;background:#1e1e1e;border-radius:2px;overflow:hidden">
          <div style="height:100%;width:30%;background:#3b82f6;border-radius:2px;animation:loading 2s ease-in-out infinite"></div>
        </div>
        <style>@keyframes loading{0%{width:10%;margin-left:0}50%{width:40%;margin-left:30%}100%{width:10%;margin-left:90%}}</style>
      </body>
    </html>
  `);
  mainWindow.show();

  await startServers();

  // Keep trying to load the frontend
  if (mainWindow) {
    const tryLoad = async (retries = 0) => {
      try {
        await mainWindow.loadURL(FRONTEND_URL);
      } catch (err) {
        if (retries < 15 && mainWindow) {
          console.log(`[Lumare] Frontend not ready, retrying in 3s... (attempt ${retries + 1})`);
          await new Promise(r => setTimeout(r, 3000));
          await tryLoad(retries + 1);
        } else {
          console.error("[Lumare] Could not load frontend after retries");
        }
      }
    };
    await tryLoad();
  }
});

app.on("window-all-closed", () => {
  // Don't quit on macOS
  if (process.platform !== "darwin") {
    // Keep running in tray
  }
});

app.on("activate", () => {
  if (mainWindow) {
    mainWindow.show();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  killServers();
});

app.on("will-quit", () => {
  killServers();
});

// Clean up on uncaught exceptions
process.on("uncaughtException", (err) => {
  console.error("[Lumare] Uncaught exception:", err);
  killServers();
});
