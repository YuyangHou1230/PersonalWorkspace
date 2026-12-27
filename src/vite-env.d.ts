/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_MOCK?: string;
  readonly VITEST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
