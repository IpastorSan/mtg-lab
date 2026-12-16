import { E2E_BENCHMARKS_DIR, assembleBenchmarks } from './benchmarks-dir';

/** Once per run, before any test: the benchmark runs the server reads. */
export default function globalSetup(): void {
  assembleBenchmarks(E2E_BENCHMARKS_DIR);
}
