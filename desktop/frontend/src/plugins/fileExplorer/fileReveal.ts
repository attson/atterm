import { defineStore } from "pinia";
import { ref } from "vue";
import type { FileLocation } from "../../lib/fileLocation";

/**
 * Bridges a "reveal this path in the file explorer" request from the terminal
 * to the (possibly not-yet-mounted) file-explorer plugin. The terminal calls
 * request(); App.vue reacts by enabling the plugin and opening the panel; the
 * FileExplorer consumes the pending path once mounted.
 */
export const useFileRevealStore = defineStore("fileReveal", () => {
  const pending = ref<FileLocation | null>(null);
  const requestSeq = ref(0);
  function request(target: string | FileLocation) {
    requestSeq.value++;
    pending.value = typeof target === "string" ? { path: target } : { ...target };
    return requestSeq.value;
  }
  function consume(expectedSeq = requestSeq.value): FileLocation | null {
    if (expectedSeq !== requestSeq.value) return null;
    const target = pending.value;
    pending.value = null;
    return target;
  }
  return { pending, requestSeq, request, consume };
});
