import { backupRequest, readSettings, validateSettings, withSettingsLock } from "../pilot-settings.mjs";

const field = selector => document.querySelector(selector);
const form = field("form");
const status = field("#status");
const save = field("#save");
const restore = field("#restore");
const clear = field("#clear");
const backupInfo = field("#backup");
let backup; // undefined when unavailable, null when this is the first backup.
let current;
let remembered;
let previewing = false;

function showSites(sites) {
  remembered = [...sites];
  field("#count").textContent = "已记住 " + sites.length + " 个站点";
  field("#sites").replaceChildren(...sites.map(site => {
    const row = document.createElement("li");
    row.textContent = site;
    return row;
  }));
  clear.disabled = !sites.length;
}

function fill(settings) {
  field("#auto").checked = settings.pilotMode === "auto";
  field("#remember").checked = settings.pilotMode === "remember";
  showSites(settings.pilotRememberedOrigins);
}

function showBackup(value) {
  backup = value;
  restore.hidden = !backup;
  if (!backup) {
    backupInfo.textContent = "还没有备份。保存授权设置后会自动创建。";
    return;
  }
  const { pilotMode, pilotRememberedOrigins } = backup.settings;
  const time = new Date(backup.savedAt).toLocaleString("zh-CN", { hour12: false });
  backupInfo.textContent = [time, pilotMode === "auto" ? "全自动授权" : "自动记忆授权",
    "已记住 " + pilotRememberedOrigins.length + " 个站点"].join(" · ");
}

function backupProblem(error) {
  backup = undefined;
  restore.hidden = true;
  backupInfo.textContent = (error.message?.startsWith("备份") ? error.message :
    "本机备份不可用。请在 Pilot 目录运行 node backup-host.mjs --install 后重新打开设置。") +
    " 仍可保存到当前扩展。";
}

try {
  current = await readSettings();
  fill(current);
  try { showBackup(await backupRequest("read")); }
  catch (error) { backupProblem(error); }
  save.disabled = false;
} catch {
  status.textContent = "读取授权设置失败，请重新打开此页。";
  backupInfo.textContent = "尚未修改本机备份。";
}

clear.addEventListener("click", () => {
  showSites([]);
  status.textContent = "点击「保存并备份」后清除站点记忆。";
});
restore.addEventListener("click", () => {
  if (!backup) return;
  fill(backup.settings);
  previewing = true;
  status.textContent = "已填入备份，尚未生效。请核对模式和已记住的站点，再点击「保存并备份」。";
});

form.addEventListener("input", () => { status.textContent = ""; });
form.addEventListener("submit", async event => {
  event.preventDefault();
  if (save.disabled) return;
  save.disabled = restore.disabled = true;
  try {
    const settings = validateSettings({
      pilotMode: field("#remember").checked ? "remember" : "auto",
      pilotRememberedOrigins: remembered
    });
    await withSettingsLock(async () => {
      if (JSON.stringify(await readSettings()) !== JSON.stringify(current))
        throw new Error("模式或站点记忆已变化，请刷新后再保存。");
      if (backup === undefined) {
        try { showBackup(await backupRequest("read")); }
        catch (error) { backupProblem(error); }
      }
      if (backup && !previewing && JSON.stringify(backup.settings) !== JSON.stringify(current) &&
          !confirm("本机备份与当前扩展设置不同。继续保存会替换备份。要继续吗？")) return;
      await chrome.storage.local.set(settings);
      current = settings;
      const restored = previewing;
      previewing = false;
      if (backup !== undefined) {
        try {
          showBackup(await backupRequest("write", { settings, expected: backup?.savedAt ?? null }));
          status.textContent = restored ? "已恢复并备份。" : "已保存到扩展并完成本机备份。";
          return;
        } catch (error) { backupProblem(error); }
      }
      status.textContent = "已保存到当前扩展，本机备份未更新。";
    });
  } catch (error) {
    status.textContent = error.message;
  } finally {
    save.disabled = restore.disabled = false;
  }
});
