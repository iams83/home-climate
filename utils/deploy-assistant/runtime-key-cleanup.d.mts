export function obsoleteRuntimeKeyNames(snapshot: {
  job: { id?: string; step: string; status: string } | null;
  process: string;
  runtimeCleanup?: { job?: string; verified: boolean; keyGenerations?: string[] } | null;
  runtimeGeneration?: { generation: string } | null;
  selected: string;
  targets: { id: string; environment: string }[];
}): string[];
