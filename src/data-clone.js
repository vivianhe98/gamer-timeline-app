import { toRaw, unref } from 'vue';

export function cloneData(value) {
  return structuredClone(toRaw(unref(value)));
}
