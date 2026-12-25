<template>
  <div class="gh-backup">
    <p class="gh-note">
      设定后，每日备份会自动上传到你的 GitHub 私人 repo（附版本历史），不再下载到本机。
      token 只存在这台浏览器，请用只授权该 repo 的 fine-grained token（Contents 读写）。
    </p>
    <label class="gh-field">
      <span>私人 repo（owner/repo）</span>
      <input v-model.trim="repo" class="gh-input" type="text" placeholder="kklic5000/xiantu-saves" autocomplete="off" />
    </label>
    <label class="gh-field">
      <span>Token（Contents 读写）</span>
      <input v-model.trim="token" class="gh-input" type="password" placeholder="github_pat_..." autocomplete="off" />
    </label>
    <div class="gh-actions">
      <button type="button" class="cc-btn small primary" :disabled="busy" @click="saveConfig"><span>保存并测试</span></button>
      <button type="button" class="cc-btn small" :disabled="busy" @click="backupNow"><span>立即备份全部</span></button>
      <button type="button" class="cc-btn small" :disabled="busy || !configured" @click="restore"><span>从 GitHub 还原</span></button>
      <button v-if="configured" type="button" class="cc-btn small" :disabled="busy" @click="clearConfig"><span>清除设定</span></button>
    </div>
    <div v-if="showDailyToggle" class="gh-row">
      <div class="gh-row-info">
        <span class="gh-row-name">每日自动备份</span>
        <span class="gh-row-desc">每天游玩时自动备份全部角色{{ configured ? '到 GitHub' : '到本机下载文件夹' }}</span>
      </div>
      <label class="gh-switch"><input v-model="dailyEnabled" type="checkbox" @change="onDailyToggle" /><span></span></label>
    </div>
    <p v-if="cloudInfo" class="gh-status">{{ cloudInfo }}</p>
    <p v-if="status" class="gh-status">{{ status }}</p>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useCharacterStore } from '@/stores/characterStore';
import { confirmDialog } from '@/composables/useDialog';
import { toast } from '@/utils/toast';
import {
  downloadFullBackup, uploadBackupToGitHub, fetchBackupFromGitHub, importBackupCharacters,
  getGitHubBackupConfig, setGitHubBackupConfig, testGitHubBackupConfig, fetchGitHubBackupInfo,
  isAutoBackupEnabled, setAutoBackupEnabled,
} from '@/utils/saveBackup';

withDefaults(defineProps<{ showDailyToggle?: boolean }>(), { showDailyToggle: false });
const emit = defineEmits<{ (e: 'configured-change', configured: boolean): void }>();

const characterStore = useCharacterStore();
const repo = ref(getGitHubBackupConfig()?.repo || '');
const token = ref(getGitHubBackupConfig()?.token || '');
const configured = ref(!!getGitHubBackupConfig());
const status = ref('');
const cloudInfo = ref('');
const busy = ref(false);
const dailyEnabled = ref(isAutoBackupEnabled());

// 显示云端状态：连的是哪个 repo、最新备份是什么时候（双电脑对不上的时候先看这里）
const refreshCloudInfo = async () => {
  if (!getGitHubBackupConfig()) {
    cloudInfo.value = '';
    return;
  }
  try {
    const info = await fetchGitHubBackupInfo();
    if (!info) {
      cloudInfo.value = `已连接 ${getGitHubBackupConfig()?.repo}，但云端还没有备份档，请按「立即备份全部」`;
      return;
    }
    const when = info.committedAt
      ? new Date(info.committedAt).toLocaleString('zh-TW', { hour12: false })
      : '时间未知';
    const mb = (info.size / 1024 / 1024).toFixed(1);
    cloudInfo.value = `云端 ${info.repo}｜最新备份 ${when}（${mb} MB）`;
  } catch (error) {
    cloudInfo.value = '云端状态查询失败：' + (error instanceof Error ? error.message : '未知错误');
  }
};

onMounted(refreshCloudInfo);

const onDailyToggle = () => {
  setAutoBackupEnabled(dailyEnabled.value);
  toast.info(dailyEnabled.value ? '每日自动备份已开启' : '每日自动备份已关闭');
};

const saveConfig = async () => {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo.value)) {
    toast.error('repo 格式不正确，请填 owner/repo，例如 kklic5000/xiantu-saves');
    return;
  }
  if (!token.value) {
    toast.error('请填入 token');
    return;
  }
  busy.value = true;
  status.value = '测试连线中…';
  try {
    const { fullName, isPrivate } = await testGitHubBackupConfig({ repo: repo.value, token: token.value });
    if (!isPrivate) {
      const ok = await confirmDialog({
        title: '警告：这是公开 repo',
        message: `${fullName} 是公开 repo，备份上去的存档全世界都看得到。强烈建议改用私人 repo。仍要使用吗？`,
        confirmText: '仍要使用',
        danger: true,
      });
      if (!ok) {
        status.value = '已取消，未保存设定';
        return;
      }
    }
    setGitHubBackupConfig({ repo: repo.value, token: token.value });
    configured.value = true;
    emit('configured-change', true);
    status.value = `已连接 ${fullName}（${isPrivate ? '私人' : '公开'} repo），每日备份将自动上传到这里`;
    toast.success('GitHub 云端备份设定完成');
    await refreshCloudInfo();
  } catch (error) {
    status.value = '';
    toast.error('连线测试失败: ' + (error instanceof Error ? error.message : '未知错误'));
  } finally {
    busy.value = false;
  }
};

const clearConfig = () => {
  setGitHubBackupConfig(null);
  configured.value = false;
  emit('configured-change', false);
  token.value = '';
  cloudInfo.value = '';
  status.value = '已清除设定，每日备份改回下载到本机';
  toast.info('GitHub 云端备份已关闭');
};

const backupNow = async () => {
  busy.value = true;
  try {
    if (getGitHubBackupConfig()) {
      const count = await uploadBackupToGitHub(characterStore.rootState.角色列表);
      toast.success(`已备份全部存档（${count} 个角色）到 GitHub 私人 repo`);
      await refreshCloudInfo();
    } else {
      const count = await downloadFullBackup(characterStore.rootState.角色列表);
      toast.success(`已备份全部存档（${count} 个角色）到下载文件夹`);
    }
  } catch (error) {
    toast.error('备份失败: ' + (error instanceof Error ? error.message : '未知错误'));
  } finally {
    busy.value = false;
  }
};

const existingIdByName = (name: string): string | null => {
  const entry = Object.entries(characterStore.rootState.角色列表 || {}).find(
    ([, p]: [string, any]) => p?.角色?.名字 === name,
  );
  return entry ? entry[0] : null;
};

const restore = async () => {
  busy.value = true;
  try {
    const list = await fetchBackupFromGitHub();
    const names = list.map((c: any) => c?.角色信息?.角色?.名字 || '未知角色');
    const overwrites = names.filter((n) => existingIdByName(n));
    const ok = await confirmDialog({
      title: '还原全存档备份',
      message: overwrites.length
        ? `确定要还原备份中的 ${list.length} 个角色（${names.join('、')}）吗？本机同名角色（${overwrites.join('、')}）将被云端版本覆盖，本机进度无法恢复。`
        : `确定要还原备份中的 ${list.length} 个角色（${names.join('、')}）吗？`,
      confirmText: overwrites.length ? '覆盖还原' : '还原',
      danger: overwrites.length > 0,
    });
    if (!ok) return;
    const { ok: done, failed, overwritten } = await importBackupCharacters(
      list,
      (d) => characterStore.importCharacter(d),
      { existingIdByName, deleteCharacter: (id) => characterStore.deleteCharacter(id) },
    );
    if (done) toast.success(`成功还原 ${done} 个角色${overwritten.length ? `（覆盖 ${overwritten.join('、')}）` : ''}`);
    if (failed.length) toast.error(`以下角色还原失败: ${failed.join('、')}`);
  } catch (error) {
    toast.error('从 GitHub 还原失败: ' + (error instanceof Error ? error.message : '未知错误'));
  } finally {
    busy.value = false;
  }
};
</script>

<style scoped>
.gh-backup {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}

.gh-note {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.5;
  opacity: 0.75;
}

.gh-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.78rem;
}

.gh-input {
  padding: 0.45rem 0.6rem;
  border-radius: 0.45rem;
  border: 1px solid rgba(212, 175, 55, 0.35);
  background: rgba(0, 0, 0, 0.25);
  color: inherit;
  font-size: 0.85rem;
  outline: none;
}

.gh-input:focus {
  border-color: rgba(212, 175, 55, 0.8);
}

.gh-actions {
  display: flex;
  gap: 0.4rem;
  flex-wrap: wrap;
}

.gh-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.8rem;
}

.gh-row-info {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.gh-row-name {
  font-size: 0.9rem;
}

.gh-row-desc {
  font-size: 0.78rem;
  opacity: 0.75;
}

.gh-switch {
  position: relative;
  flex: none;
  width: 2.6rem;
  height: 1.45rem;
}

.gh-switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.gh-switch span {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  transition: background 0.2s;
  cursor: pointer;
}

.gh-switch span::before {
  content: '';
  position: absolute;
  width: 1.15rem;
  height: 1.15rem;
  left: 0.15rem;
  top: 0.15rem;
  border-radius: 50%;
  background: #e8e4d8;
  transition: transform 0.2s;
}

.gh-switch input:checked + span {
  background: rgba(212, 175, 55, 0.75);
}

.gh-switch input:checked + span::before {
  transform: translateX(1.15rem);
}

.gh-status {
  margin: 0;
  font-size: 0.78rem;
  color: #d4af37;
}
</style>
