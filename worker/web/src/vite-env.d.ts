/// <reference types="vite/client" />

/** True in the single-file preview build (fake data, simulated calling). */
declare const __PREVIEW__: boolean;

/** The preview's fake voicemail audio, made from the dataset at build time: call id to data URL. */
declare module "virtual:preview-audio" {
  const audio: Record<string, string>;
  export default audio;
}
