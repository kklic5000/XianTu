/**
 * 全存档备份：把所有角色（含「上次对话」最新进度）打包成一个
 * dad.bundle(type=backup) 下载到本机。
 *
 * 存档平时只住在浏览器 IndexedDB，清网站资料或换电脑即全部消失；
 * 每日自动备份（角色管理页可关闭）保证手边永远有一份最近的进度。
 * 还原：在角色管理页点「导入」，选备份档即可逐一还原所有角色。
 */
import { createDadBundle } from './dadBundle';
import { downloadText } from './gameDisplay';
import { toast } from './toast';
import { isSaveDataV3, migrateSaveDataToLatest } from './saveMigration';

const AUTO_BACKUP_KEY = 'xiantu_auto_backup_enabled';
const LAST_BACKUP_KEY = 'xiantu_last_backup_date';

const pad = (n: number) => String(n).padStart(2, '0');

export function localDateString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isAutoBackupEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_BACKUP_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setAutoBackupEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_BACKUP_KEY, enabled ? '1' : '0');
  } catch {
    // localStorage 不可用时静默失败
  }
}

/** 尽量迁移到 V3 再备份；失败时备份原始数据，保证「能备份」 */
function toExportable(raw: unknown): unknown {
  if (!raw) return raw;
  try {
    return isSaveDataV3(raw as any) ? raw : migrateSaveDataToLatest(raw as any).migrated;
  } catch (e) {
    console.warn('[全存档备份] 迁移失败，备份原始数据', e);
    return raw;
  }
}

/**
 * 打包全部角色并下载备份档，返回备份的角色数。
 * characterList 为 characterStore.rootState.角色列表。
 */
export async function downloadFullBackup(characterList: Record<string, any>): Promise<number> {
  const { loadSaveData } = await import('./indexedDBManager');
  const characters: Array<{ 角色ID: string; 角色信息: any; 存档列表: any[] }> = [];

  for (const [charId, character] of Object.entries(characterList || {})) {
    if (!character) continue;
    const slots = Object.values(character.存档列表 || {}) as any[];
    const saves: any[] = [];
    for (const save of slots) {
      if (!save) continue;
      const slotKey = save.id || save.存档名;
      if (!slotKey) continue;
      const data = await loadSaveData(charId, slotKey);
      if (!data) {
        console.warn(`[全存档备份] 角色 ${charId} 存档「${save.存档名}」数据为空，跳过`);
        continue;
      }
      saves.push({ ...save, 存档数据: toExportable(data) });
    }
    characters.push({
      角色ID: charId,
      角色信息: JSON.parse(JSON.stringify(character)),
      存档列表: saves,
    });
  }

  if (!characters.length) throw new Error('没有可备份的角色');

  const bundle = createDadBundle('backup', { characters });
  downloadText(`仙途-全存档备份-${localDateString()}.json`, JSON.stringify(bundle, null, 2));
  try {
    localStorage.setItem(LAST_BACKUP_KEY, localDateString());
  } catch {
    // 忽略
  }
  return characters.length;
}

/**
 * 每日自动备份：开关开启且今天还没备份过时，下载一份全存档备份。
 * 在每回合成功后调用即可，内部按日期节流，同日只跑一次。
 */
export async function maybeDailyAutoBackup(characterList: Record<string, any>): Promise<void> {
  if (!isAutoBackupEnabled()) return;
  if (!characterList || !Object.keys(characterList).length) return;
  let last = '';
  try {
    last = localStorage.getItem(LAST_BACKUP_KEY) || '';
  } catch {
    // 忽略
  }
  if (last === localDateString()) return;
  const count = await downloadFullBackup(characterList);
  toast.info(`已自动备份全部存档（${count} 个角色）到下载文件夹，可在角色管理页关闭每日备份`);
}
