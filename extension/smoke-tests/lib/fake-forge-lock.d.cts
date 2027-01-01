export function holdForge(file: string): void;
export function withForge<T>(file: string, edit: () => T): T;
export function saveForge(file: string, state: unknown): void;
