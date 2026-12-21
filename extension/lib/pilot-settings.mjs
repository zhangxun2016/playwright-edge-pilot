// Shared by the extension and the local backup host. Never include credentials.
export const backupHost = "com.playwright_edge_pilot.backup";
const legacy = ["pilotOrigins", "pilotNumberOrigins", "pilotAutoByNumber"];
export const settingKeys = ["pilotMode", "pilotRememberedOrigins", ...legacy];

export function webUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\x00-\x20\\]/.test(value))
    throw new Error("请使用完整的 HTTP 或 HTTPS 网址。");
  const url = new URL(value);
  if (url.username || url.password || url.hostname.includes("*"))
    throw new Error("网址不能含用户名、密码或通配符。");
  return url;
}

function origins(values) {
  if (!Array.isArray(values) || !values.every(value => webUrl(value).origin === value))
    throw new Error("授权记录包含无效站点。");
  return [...new Set(values)];
}

export function validateSettings(data) {
  if (data && Object.keys(data).length === 2 && ["auto", "remember"].includes(data.pilotMode))
    return { pilotMode: data.pilotMode, pilotRememberedOrigins: origins(data.pilotRememberedOrigins) };
  // Strict validation of 0.6.3 backup files, including their disabled state.
  if (data && Object.keys(data).length === legacy.length && typeof data.pilotAutoByNumber === "boolean") {
    const pilotOrigins = origins(data.pilotOrigins);
    const pilotNumberOrigins = origins(data.pilotNumberOrigins);
    if (!data.pilotAutoByNumber || pilotNumberOrigins.length)
      return { pilotOrigins, pilotNumberOrigins, pilotAutoByNumber: data.pilotAutoByNumber };
  }
  throw new Error("授权设置格式无效。");
}

export function localSettings(data) {
  if ("pilotMode" in data || "pilotRememberedOrigins" in data)
    return validateSettings({ pilotMode: data.pilotMode, pilotRememberedOrigins: data.pilotRememberedOrigins });
  const old = validateSettings({ pilotOrigins: data.pilotOrigins ?? [],
    pilotNumberOrigins: data.pilotNumberOrigins ?? [], pilotAutoByNumber: data.pilotAutoByNumber ?? false });
  return { pilotMode: "auto", pilotRememberedOrigins: [...new Set([
    ...old.pilotOrigins, ...(old.pilotAutoByNumber ? old.pilotNumberOrigins : [])
  ])] };
}

export async function readSettings() {
  return localSettings(await chrome.storage.local.get(settingKeys));
}

export async function siteAllowed(url) {
  const { origin } = webUrl(url);
  const settings = await readSettings();
  return settings.pilotMode === "auto" || settings.pilotRememberedOrigins.includes(origin);
}

export async function backupRequest(action, fields = {}) {
  const result = await chrome.runtime.sendNativeMessage(backupHost, { action, ...fields });
  if (!result?.ok) throw new Error(result?.error || "无法访问本机备份。");
  if (!result.backup) return null;
  return { ...result.backup, settings: localSettings(validateSettings(result.backup.settings)) };
}

export function withSettingsLock(fn) {
  return navigator.locks.request("edge-pilot-settings", fn);
}

export async function rememberSite(url) {
  const { origin } = webUrl(url);
  await withSettingsLock(async () => {
    const current = await readSettings();
    if (current.pilotMode !== "remember" || current.pilotRememberedOrigins.includes(origin)) return;
    const settings = validateSettings({ ...current, pilotRememberedOrigins: [...current.pilotRememberedOrigins, origin] });
    await chrome.storage.local.set(settings);
    // Never overwrite a different profile's backup when a site is learned.
    try {
      const backup = await backupRequest("read");
      if (!backup || JSON.stringify(backup.settings) === JSON.stringify(current))
        await backupRequest("write", { settings, expected: backup?.savedAt ?? null });
    } catch {
      console.warn("站点已记住，本机备份未更新。");
    }
  });
}

export async function backupOnUpdate({ reason }) {
  if (reason !== "update") return;
  const data = await chrome.storage.local.get(settingKeys);
  if (Object.keys(data).length) await backupRequest("seed", { settings: localSettings(data) });
}
