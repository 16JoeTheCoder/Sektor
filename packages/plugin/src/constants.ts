export const SEKTOR_PLUGIN_ID = "sektor";
export const SEKTOR_VERSION = "0.2.0";

/** Serializable options carried by the Astro descriptor into `createPlugin()`. */
export interface SektorDescriptorOptions {
	kvBinding?: string;
}
