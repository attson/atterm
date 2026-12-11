<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { Search } from "lucide-vue-next";
import type { SSHHost } from "../../lib/api";
import { useI18n } from "../../i18n/useI18n";
import { matchesSSHHost } from "../../lib/sshListSearch";
import type { SftpSource } from "./sftpWorkspaceModel";

const props = defineProps<{
  source: SftpSource;
  hosts: SSHHost[];
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (event: "select", source: SftpSource): void;
}>();

const { t } = useI18n();
const open = ref(false);
const query = ref("");
const root = ref<HTMLElement | null>(null);
const searchInput = ref<HTMLInputElement | null>(null);

const selectedLabel = computed(() => {
  const source = props.source;
  if (source.kind === "local") return t("sftp.localMachine");
  const host = props.hosts.find((candidate) => candidate.id === source.hostId);
  return host ? host.alias?.trim() || host.host : "";
});

const filteredHosts = computed(() => props.hosts.filter((host) => matchesSSHHost(host, query.value)));
const groupedHosts = computed(() => {
  const groups = new Map<string, { key: string; label: string; hosts: SSHHost[] }>();
  for (const host of filteredHosts.value) {
    const path = host.group_path?.map((part) => part.trim()).filter(Boolean) ?? [];
    const key = JSON.stringify(path);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        label: path.length ? path.join(" / ") : t("sftp.ungroupedHosts"),
        hosts: [],
      };
      groups.set(key, group);
    }
    group.hosts.push(host);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.key === "[]") return 1;
    if (b.key === "[]") return -1;
    return a.label.localeCompare(b.label);
  });
});

async function toggleMenu() {
  if (props.disabled) return;
  open.value = !open.value;
  if (!open.value) return;
  query.value = "";
  document.addEventListener("mousedown", onDocumentMousedown);
  await nextTick();
  searchInput.value?.focus();
}

function closeMenu() {
  open.value = false;
  document.removeEventListener("mousedown", onDocumentMousedown);
}

function onDocumentMousedown(event: MouseEvent) {
  const target = event.target as Node | null;
  if (target && root.value?.contains(target)) return;
  closeMenu();
}

function selectLocal() {
  closeMenu();
  if (props.source.kind !== "local") emit("select", { kind: "local" });
}

function selectHost(hostId: string) {
  closeMenu();
  if (props.source.kind !== "ssh" || props.source.hostId !== hostId) {
    emit("select", { kind: "ssh", hostId });
  }
}

onBeforeUnmount(() => document.removeEventListener("mousedown", onDocumentMousedown));
</script>

<template>
  <div ref="root" class="source-picker" data-test="source-picker">
    <button
      type="button"
      class="trigger"
      data-test="source-picker-trigger"
      data-testid="select-trigger"
      :aria-label="t('sftp.source')"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :disabled="disabled"
      @click="toggleMenu"
      @keydown.escape="closeMenu"
    >
      <span>{{ selectedLabel }}</span>
    </button>

    <div v-if="open" class="menu" data-testid="select-menu">
      <label class="search">
        <Search :size="14" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="query"
          data-test="source-picker-search"
          :placeholder="t('sftp.searchHosts')"
          @keydown.escape="closeMenu"
        />
      </label>

      <div class="options" role="listbox">
        <button
          v-if="!query.trim()"
          type="button"
          class="option"
          :class="{ selected: source.kind === 'local' }"
          data-test="source-picker-option"
          data-testid="select-option"
          role="option"
          :aria-selected="source.kind === 'local'"
          @click="selectLocal"
        >
          <span class="option-label">{{ t("sftp.localMachine") }}</span>
        </button>

        <section v-for="group in groupedHosts" :key="group.key" class="group">
          <h4 data-test="source-picker-group">{{ group.label }}</h4>
          <button
            v-for="host in group.hosts"
            :key="host.id"
            type="button"
            class="option"
            :class="{ selected: source.kind === 'ssh' && source.hostId === host.id }"
            data-test="source-picker-option"
            data-testid="select-option"
            role="option"
            :aria-selected="source.kind === 'ssh' && source.hostId === host.id"
            @click="selectHost(host.id)"
          >
            <span class="option-label">{{ host.alias?.trim() || host.host }}</span>
            <span class="option-description">{{ host.user }}@{{ host.host }}</span>
          </button>
        </section>

        <p v-if="query.trim() && filteredHosts.length === 0" class="empty">{{ t("sftp.noMatchingHosts") }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.source-picker { position: relative; width: 100%; }
.trigger { box-sizing: border-box; width: 100%; height: 32px; padding: 6px 10px; justify-content: space-between; text-align: left; }
.trigger::after { content: "▾"; color: #8b949e; font-size: 11px; }
.trigger span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu { position: absolute; z-index: 1000; top: calc(100% + 4px); left: 0; width: max(100%, 300px); max-width: min(420px, calc(100vw - 32px)); overflow: hidden; border: 1px solid #30363d; border-radius: 6px; background: #161b22; box-shadow: 0 8px 24px rgba(0,0,0,.45); }
.search { position: relative; display: flex; align-items: center; padding: 7px; border-bottom: 1px solid #30363d; }
.search svg { position: absolute; left: 15px; color: #8b949e; }
.search input { width: 100%; padding-left: 28px; }
.options { max-height: 300px; overflow-y: auto; padding: 4px 0; }
.group h4 { margin: 0; padding: 7px 10px 4px; color: #8b949e; font-size: 11px; font-weight: 600; text-transform: none; }
.option { position: relative; box-sizing: border-box; width: 100%; height: auto; min-height: 38px; padding: 6px 10px; flex-direction: column; align-items: flex-start; gap: 2px; border: 0; border-radius: 0; background: transparent; text-align: left; }
.option:hover { background: #21262d; }
.option.selected::before { content: ""; position: absolute; inset: 4px auto 4px 0; width: 2px; border-radius: 2px; background: #2f81f7; }
.option-label { color: #f0f6fc; font-size: 13px; line-height: 1.25; }
.option-description { color: #8b949e; font-size: 11px; line-height: 1.25; }
.empty { margin: 0; padding: 20px 10px; color: #8b949e; text-align: center; font-size: 12px; }
</style>
