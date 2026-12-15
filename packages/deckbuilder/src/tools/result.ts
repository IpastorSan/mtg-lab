/**
 * What a tool hands back: a short text the model reads, and the same answer as
 * data for renderers and scripts. A failure is a result too — a sentence the
 * model can act on — so nothing a tool is asked can surface as a throw.
 */
export interface ToolOutput<D> {
  readonly text: string;
  readonly details: D | null;
  readonly isError: boolean;
}

export function ok<D>(text: string, details: D): ToolOutput<D> {
  return { text, details, isError: false };
}

export function failure(text: string): ToolOutput<never> {
  return { text, details: null, isError: true };
}

/** Run a tool body, turning anything it throws into a readable failure. */
export async function guarded<D>(
  body: () => ToolOutput<D> | Promise<ToolOutput<D>>,
): Promise<ToolOutput<D>> {
  try {
    return await body();
  } catch (error) {
    return failure(`Error: ${error instanceof Error ? error.message : String(error)}`);
  }
}
