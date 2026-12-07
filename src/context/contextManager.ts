import * as path from 'path';
import {
  DotenvConfigSpec,
  EnvironmentContext,
  EnvPrefixConfig,
  FieldCertainty,
  FrameworkId,
  NextEnvLoaderSpec,
  ResolutionReadiness,
  RunProfileCandidate,
} from '../types';
import {
  inspectPackageScripts,
  NextConfigInspection,
  TestRunnerConfigInspection,
  ViteConfigInspection,
} from './configInspector';
import { hasPackageDependency, PackageJsonSummary } from './projectDetector';

export interface PersistedProjectOverride {
  framework?: FrameworkId;
  mode?: string | null;
  selectedRunProfileId?: string;
  assumedConvention?: boolean;
  selectedTemplatePath?: string;
  promoted?: boolean;
}

export interface ProjectContextBuildInput {
  workspaceRoot: string;
  packageRoot: string;
  packageJson?: PackageJsonSummary;
  viteConfig?: ViteConfigInspection;
  hasViteConfigFile?: boolean;
  nextConfig?: NextConfigInspection;
  hasNextConfigFile?: boolean;
  testRunnerConfig?: TestRunnerConfigInspection;
  entryDotenvSpecs?: DotenvConfigSpec[];
  nextEnvLoaders?: NextEnvLoaderSpec[];
  override?: PersistedProjectOverride;
}

const DEFAULT_VITE_PREFIX: EnvPrefixConfig = {
  prefixes: ['VITE_'],
  certainty: 'inferred',
  isInvalidEmpty: false,
  source: "default 'VITE_'",
};

function resolveVitePrefix(viteConfig?: ViteConfigInspection): EnvPrefixConfig {
  if (!viteConfig) {
    return { ...DEFAULT_VITE_PREFIX };
  }
  switch (viteConfig.envPrefix.kind) {
    case 'invalid_empty':
      return {
        prefixes: [],
        certainty: 'confirmed',
        isInvalidEmpty: true,
        source: 'vite.config (invalid empty envPrefix)',
      };
    case 'dynamic':
      return {
        prefixes: [],
        certainty: 'unknown',
        isInvalidEmpty: false,
        source: 'vite.config (dynamic envPrefix)',
      };
    case 'literal':
      return {
        prefixes: viteConfig.envPrefix.prefixes,
        certainty: 'confirmed',
        isInvalidEmpty: false,
        source: 'vite.config',
      };
    default:
      return { ...DEFAULT_VITE_PREFIX };
  }
}

function getProfileSignature(profile: RunProfileCandidate): string {
  if (profile.framework === 'node') {
    const files = (profile.nodeEnvFiles ?? [])
      .map((f) => `${f.optional ? '?' : '!'}${f.resolvedPath ?? f.rawArg}`)
      .join(',');
    return `node:${files}`;
  }
  if (profile.framework === 'dotenv') {
    const d = profile.dotenvConfig;
    return `dotenv:${d?.invocationKind ?? 'api'}:${d?.override ? '1' : '0'}:${(d?.paths ?? []).join(',')}`;
  }
  if (profile.framework === 'vite') {
    return `vite:${profile.mode ?? 'unknown'}:${profile.viteCliRoot ?? ''}`;
  }
  return `${profile.framework}:${profile.mode ?? 'unknown'}`;
}

function resolveNextEnvLoaderMode(
  loader: NextEnvLoaderSpec,
  testModeEstablished: boolean
): { mode: string | null; uncertaintyReasons: string[] } {
  const uncertaintyReasons: string[] = [];
  if (loader.certainty === 'unknown') {
    uncertaintyReasons.push('Dynamic projectDir passed to @next/env loadEnvConfig().');
  }

  // NODE_ENV=test always takes precedence over the optional dev boolean argument
  if (testModeEstablished) {
    return { mode: 'test', uncertaintyReasons };
  }

  if (loader.devArgument === true) {
    return { mode: 'development', uncertaintyReasons };
  }
  if (loader.devArgument === false) {
    return { mode: 'production', uncertaintyReasons };
  }
  if (loader.devArgument === 'dynamic') {
    uncertaintyReasons.push(
      'Dynamic second (dev) argument passed to @next/env loadEnvConfig(); effective mode cannot be determined statically.'
    );
    return { mode: null, uncertaintyReasons };
  }

  uncertaintyReasons.push(
    '@next/env loadEnvConfig() omits the second (dev) argument and NODE_ENV=test is not established; select an explicit mode.'
  );
  return { mode: null, uncertaintyReasons };
}

/**
 * Resolves a project's EnvironmentContext conservatively without executing user code.
 */
export function buildEnvironmentContext(input: ProjectContextBuildInput): EnvironmentContext {
  const { workspaceRoot, packageRoot, packageJson, viteConfig, nextConfig, override } = input;
  const projectName = packageJson?.name || path.basename(packageRoot) || 'workspace';
  const hasViteDep = hasPackageDependency(packageJson, 'vite');
  const hasNextDep = hasPackageDependency(packageJson, 'next');
  const hasVite = Boolean(hasViteDep || input.hasViteConfigFile || viteConfig);
  const hasNext = Boolean(hasNextDep || input.hasNextConfigFile || nextConfig);

  // 1. Inspect scripts to discover RunProfileCandidates
  const inspectedScripts = inspectPackageScripts(
    packageJson?.scripts,
    packageRoot,
    hasNext,
    hasVite
  );

  const runProfiles: RunProfileCandidate[] = [];
  const entryDotenvSpecs = input.entryDotenvSpecs ?? [];
  const nextEnvLoaders = input.nextEnvLoaders ?? [];
  const attachedNextEnvSources = new Set<string>();
  const hasScriptTestEnv = inspectedScripts.some((s) => s.inlineNodeEnv === 'test');
  const testRunnerEstablishesTest = Boolean(input.testRunnerConfig?.setsNodeEnvTest);

  for (const item of inspectedScripts) {
    const matchingNextEnv = item.entryFile
      ? nextEnvLoaders.find(
          (l) => l.sourceFile === item.entryFile && l.reachability !== 'candidate_only'
        )
      : undefined;

    if (item.profile) {
      if (matchingNextEnv && item.profile.framework === 'nextjs' && item.profile.mode === 'test') {
        attachedNextEnvSources.add(matchingNextEnv.sourceFile);
        const resolvedLoader = resolveNextEnvLoaderMode(matchingNextEnv, true);
        runProfiles.push({
          ...item.profile,
          nextEnvLoader: matchingNextEnv,
          uncertaintyReasons: [
            ...item.profile.uncertaintyReasons,
            ...resolvedLoader.uncertaintyReasons,
          ],
        });
      } else {
        runProfiles.push(item.profile);
      }
      continue;
    }

    if (item.entryFile) {
      // Check if an entry script loads dotenv
      const matchingDotenv = entryDotenvSpecs.find(
        (d) => d.sourceFile === item.entryFile && d.reachability !== 'candidate_only'
      );
      if (matchingDotenv) {
        runProfiles.push({
          id: `script:${item.scriptName}`,
          label: `npm script "${item.scriptName}" (dotenv in ${path.basename(item.entryFile)})`,
          framework: 'dotenv',
          mode: null,
          cwd: packageRoot,
          cwdCertainty: 'confirmed',
          dotenvConfig: matchingDotenv,
          uncertaintyReasons: [],
        });
      }

      // Check if an entry script calls @next/env loadEnvConfig(...)
      if (matchingNextEnv) {
        attachedNextEnvSources.add(matchingNextEnv.sourceFile);
        const scriptSetsTest = item.inlineNodeEnv === 'test';
        const { mode: inferredMode, uncertaintyReasons } = resolveNextEnvLoaderMode(
          matchingNextEnv,
          scriptSetsTest
        );
        runProfiles.push({
          id: `script:${item.scriptName}`,
          label: `npm script "${item.scriptName}" (@next/env loadEnvConfig${inferredMode ? ` · ${inferredMode}` : ''})`,
          framework: 'nextjs',
          mode: inferredMode,
          cwd: packageRoot,
          cwdCertainty: 'confirmed',
          nextEnvLoader: matchingNextEnv,
          uncertaintyReasons,
        });
      }
    }
  }

  // Add test-runner / @next/env test profile ONLY when test execution context establishes NODE_ENV=test
  if (hasNext && testRunnerEstablishesTest) {
    const reachableLoader = nextEnvLoaders.find((l) => l.reachability === 'test_setup');
    if (reachableLoader) {
      attachedNextEnvSources.add(reachableLoader.sourceFile);
    }
    const alreadyHasTestProfile = runProfiles.some((p) => p.framework === 'nextjs' && p.mode === 'test');
    if (!alreadyHasTestProfile) {
      const loaderReasons = reachableLoader
        ? resolveNextEnvLoaderMode(reachableLoader, true).uncertaintyReasons
        : [];
      runProfiles.push({
        id: 'config:test-runner',
        label: 'Test runner config (Next.js · NODE_ENV=test)',
        framework: 'nextjs',
        mode: 'test',
        cwd: packageRoot,
        cwdCertainty: 'confirmed',
        nextEnvLoader: reachableLoader,
        uncertaintyReasons: loaderReasons,
      });
    }
  }

  for (const loader of nextEnvLoaders) {
    if (attachedNextEnvSources.has(loader.sourceFile)) {
      continue;
    }
    if (loader.reachability === 'test_setup') {
      // A verified test_setup qualifies for test mode only when test context establishes NODE_ENV=test
      // (either via testRunnerConfig.setsNodeEnvTest, a script with NODE_ENV=test, or unit-level test_setup when no conflicting testRunnerConfig disables it)
      const testContextEstablished =
        testRunnerEstablishesTest || hasScriptTestEnv || input.testRunnerConfig === undefined;
      const { mode: inferredMode, uncertaintyReasons } = resolveNextEnvLoaderMode(
        loader,
        testContextEstablished
      );
      runProfiles.push({
        id: `nextenv:${path.basename(loader.sourceFile)}`,
        label: `@next/env loadEnvConfig (${path.basename(loader.sourceFile)}${inferredMode ? ` · ${inferredMode}` : ''})`,
        framework: 'nextjs',
        mode: inferredMode,
        cwd: packageRoot,
        cwdCertainty: 'confirmed',
        nextEnvLoader: loader,
        uncertaintyReasons,
      });
    } else if (loader.reachability === 'entry_script') {
      // Ordinary entry script does NOT infer test mode unless NODE_ENV=test is established
      const { mode: inferredMode, uncertaintyReasons } = resolveNextEnvLoaderMode(
        loader,
        hasScriptTestEnv
      );
      runProfiles.push({
        id: `nextenv:${path.basename(loader.sourceFile)}`,
        label: `@next/env loadEnvConfig (${path.basename(loader.sourceFile)}${inferredMode ? ` · ${inferredMode}` : ''})`,
        framework: 'nextjs',
        mode: inferredMode,
        cwd: packageRoot,
        cwdCertainty: 'confirmed',
        nextEnvLoader: loader,
        uncertaintyReasons,
      });
    }
  }

  // Also check package.json `main` for dotenv if no script profile already captured it
  if (packageJson?.main && !runProfiles.some((p) => p.framework === 'dotenv')) {
    const mainPath = path.resolve(packageRoot, packageJson.main);
    const mainDotenv = entryDotenvSpecs.find((d) => d.sourceFile === mainPath);
    if (mainDotenv) {
      runProfiles.push({
        id: `main:${packageJson.main}`,
        label: `package main "${packageJson.main}" (dotenv)`,
        framework: 'dotenv',
        mode: null,
        cwd: packageRoot,
        cwdCertainty: 'confirmed',
        dotenvConfig: mainDotenv,
        uncertaintyReasons: [],
      });
    }
  }

  // Candidate-only dotenv / @next/env loaders (found in non-entry/unreached files)
  for (const d of entryDotenvSpecs) {
    if (d.reachability === 'candidate_only' && !runProfiles.some((p) => p.dotenvConfig?.sourceFile === d.sourceFile)) {
      runProfiles.push({
        id: `candidate:dotenv:${d.sourceFile}`,
        label: `Candidate: dotenv in ${path.relative(packageRoot, d.sourceFile) || path.basename(d.sourceFile)} (reachability unverified)`,
        framework: 'dotenv',
        mode: null,
        cwd: packageRoot,
        cwdCertainty: 'inferred',
        dotenvConfig: d,
        uncertaintyReasons: ['dotenv.config() reachability could not be verified statically from an active entry script.'],
      });
    }
  }

  for (const loader of nextEnvLoaders) {
    if (loader.reachability === 'candidate_only' && !runProfiles.some((p) => p.nextEnvLoader?.sourceFile === loader.sourceFile)) {
      const { mode: candidateMode, uncertaintyReasons } = resolveNextEnvLoaderMode(loader, false);
      runProfiles.push({
        id: `candidate:nextenv:${loader.sourceFile}`,
        label: `Candidate: @next/env in ${path.relative(packageRoot, loader.sourceFile) || path.basename(loader.sourceFile)}`,
        framework: 'nextjs',
        mode: candidateMode,
        cwd: packageRoot,
        cwdCertainty: 'inferred',
        nextEnvLoader: loader,
        uncertaintyReasons: [
          '@next/env loadEnvConfig() reachability could not be verified statically.',
          ...uncertaintyReasons,
        ],
      });
    }
  }

  // Filter active/non-candidate profiles for automatic inference
  const executableProfiles = runProfiles.filter(
    (p) => !p.id.startsWith('candidate:')
  );

  // 2. Determine framework, mode, readiness, and active profile
  let framework: FrameworkId = 'generic';
  let mode: string | null = null;
  let modeCertainty: FieldCertainty = 'unknown';
  let suggestedMode: string | undefined;
  let selectedRunProfileId: string | undefined;
  let contextSource: EnvironmentContext['contextSource'] = 'unknown';
  let resolutionReadiness: ResolutionReadiness = 'unresolved_no_loader';
  const detectionNotes: string[] = [];
  let activeProfile: RunProfileCandidate | undefined;

  if (override?.assumedConvention) {
    framework = 'generic';
    mode = null;
    modeCertainty = 'confirmed';
    contextSource = 'manual_assumed_convention';
    resolutionReadiness = 'ready';
    detectionNotes.push(
      'Manually assumed conventional dotenv-style (.env.local > .env). This is a user-assumed convention, not confirmed runtime behaviour.'
    );
  } else if (override?.selectedRunProfileId) {
    const matched = runProfiles.find((p) => p.id === override.selectedRunProfileId);
    if (matched) {
      activeProfile = matched;
      selectedRunProfileId = matched.id;
      framework = matched.framework;
      mode = matched.mode;
      modeCertainty = matched.mode ? 'inferred' : 'unknown';
      contextSource = 'script_selected';
      resolutionReadiness = 'ready';
      detectionNotes.push(
        `Inferred from selected profile "${matched.label}" (static script analysis; not confirmed live runtime state).`
      );
      detectionNotes.push(...matched.uncertaintyReasons);
    }
  } else if (override?.framework) {
    framework = override.framework;
    mode = override.mode ?? null;
    contextSource = 'manual';
    modeCertainty = mode ? 'confirmed' : 'unknown';
    if ((framework === 'vite' || framework === 'nextjs') && !mode) {
      resolutionReadiness = 'unresolved_ambiguity';
      suggestedMode = 'development';
      detectionNotes.push(`Framework "${framework}" selected without a mode.`);
    } else if (framework === 'generic') {
      resolutionReadiness = 'unresolved_no_loader';
      detectionNotes.push('No automatic .env loader selected; discovered files are candidates only.');
    } else {
      resolutionReadiness = 'ready';
      detectionNotes.push(`Manually configured ${framework}${mode ? ` (${mode})` : ''}.`);
    }
  }

  // Automatic detection if not resolved via manual override
  if (!override?.assumedConvention && contextSource !== 'script_selected' && contextSource !== 'manual') {
    const uniqueSignatures = new Map<string, RunProfileCandidate>();
    for (const p of executableProfiles) {
      const sig = getProfileSignature(p);
      if (!uniqueSignatures.has(sig)) {
        uniqueSignatures.set(sig, p);
      }
    }

    if (uniqueSignatures.size === 1) {
      const sole = Array.from(uniqueSignatures.values())[0];
      activeProfile = sole;
      framework = sole.framework;
      mode = sole.mode;
      modeCertainty = sole.mode ? 'inferred' : 'unknown';
      selectedRunProfileId = sole.id;
      contextSource = 'script_inferred';
      resolutionReadiness = 'ready';
      detectionNotes.push(
        `Inferred from ${sole.label} (static analysis; not confirmed live runtime state).`
      );
      detectionNotes.push(...sole.uncertaintyReasons);
    } else if (uniqueSignatures.size > 1) {
      const firstFw = executableProfiles[0].framework;
      const allSameFw = executableProfiles.every((p) => p.framework === firstFw);
      framework = allSameFw ? firstFw : hasNext ? 'nextjs' : hasVite ? 'vite' : 'node';
      mode = null;
      modeCertainty = 'unknown';
      contextSource = 'unresolved';
      resolutionReadiness = 'unresolved_ambiguity';
      if (framework === 'vite' || framework === 'nextjs') {
        suggestedMode = 'development';
      }
      detectionNotes.push(
        `Multiple distinct modes or loader scripts detected (${executableProfiles.map((p) => p.label).join('; ')}). Select an explicit context to resolve.`
      );
    } else {
      // Zero executable profiles
      if (hasNext) {
        framework = 'nextjs';
        mode = null;
        modeCertainty = 'unknown';
        suggestedMode = 'development';
        contextSource = 'unresolved';
        resolutionReadiness = 'unresolved_ambiguity';
        detectionNotes.push('Next.js detected without a single unambiguous mode script.');
      } else if (hasVite) {
        framework = 'vite';
        mode = null;
        modeCertainty = 'unknown';
        suggestedMode = 'development';
        contextSource = 'unresolved';
        resolutionReadiness = 'unresolved_ambiguity';
        detectionNotes.push('Vite detected without a single unambiguous mode script.');
      } else {
        framework = 'generic';
        mode = null;
        modeCertainty = 'unknown';
        contextSource = 'unknown';
        resolutionReadiness = 'unresolved_no_loader';
        detectionNotes.push(
          'No automatic .env loader detected. Plain Node.js does not load .env files automatically.'
        );
      }
    }
  }

  // 3. Validate loader-specific uncertainty triggers
  if (activeProfile) {
    if (activeProfile.cwdCertainty === 'unknown') {
      resolutionReadiness = 'unresolved_dynamic';
    }
    if (activeProfile.nodeEnvFiles?.some((f) => f.certainty === 'unknown')) {
      resolutionReadiness = 'unresolved_dynamic';
      detectionNotes.push('One or more --env-file paths or script cwd could not be resolved statically.');
    }
    if (activeProfile.dotenvConfig) {
      if (activeProfile.dotenvConfig.customProcessEnv) {
        resolutionReadiness = 'unresolved_dynamic';
        detectionNotes.push(
          'dotenv.config({ processEnv: customObject }) writes to a custom target object, not process.env. Ordinary process.env resolution is unsupported for this call.'
        );
      } else if (activeProfile.dotenvConfig.certainty === 'unknown') {
        resolutionReadiness = 'unresolved_dynamic';
        detectionNotes.push('dotenv configuration path, override, or cwd is dynamic or incomplete.');
      }
    }
    if (activeProfile.nextEnvLoader) {
      if (activeProfile.nextEnvLoader.certainty === 'unknown') {
        resolutionReadiness = 'unresolved_dynamic';
        if (
          !detectionNotes.includes(
            'Dynamic projectDir passed to @next/env loadEnvConfig().'
          )
        ) {
          detectionNotes.push(
            '@next/env loadEnvConfig(projectDir) directory could not be resolved statically.'
          );
        }
      }
      if (activeProfile.mode === null) {
        if (activeProfile.nextEnvLoader.devArgument === 'dynamic') {
          resolutionReadiness = 'unresolved_dynamic';
        } else if (resolutionReadiness === 'ready') {
          resolutionReadiness = 'unresolved_ambiguity';
        }
      }
    }
    if (
      (framework === 'vite' || framework === 'nextjs') &&
      mode === null &&
      resolutionReadiness === 'ready'
    ) {
      resolutionReadiness = 'unresolved_ambiguity';
    }
  }

  // 4. Vite root & envDir separation (https://vite.dev/config/shared-options)
  let viteRoot: string | null = packageRoot;
  let viteRootCertainty: FieldCertainty = 'inferred';
  let envDir: string | null = packageRoot;
  let envDirCertainty: FieldCertainty = 'inferred';
  const envPrefix = resolveVitePrefix(viteConfig);

  if (framework === 'vite') {
    const profileCwd: string | null = activeProfile
      ? activeProfile.cwd
      : contextSource === 'manual'
        ? packageRoot
        : packageRoot;

    // Resolve viteRoot against profileCwd
    if (activeProfile && activeProfile.cwdCertainty === 'unknown') {
      viteRoot = null;
      viteRootCertainty = 'unknown';
      if (resolutionReadiness === 'ready') {
        resolutionReadiness = 'unresolved_dynamic';
      }
      detectionNotes.push('Vite working directory could not be established statically.');
    } else if (activeProfile?.viteCliRootCertainty === 'unknown') {
      viteRoot = null;
      viteRootCertainty = 'unknown';
      if (resolutionReadiness === 'ready') {
        resolutionReadiness = 'unresolved_dynamic';
      }
      detectionNotes.push('Vite CLI root argument could not be resolved statically.');
    } else if (viteConfig?.root.kind === 'dynamic') {
      viteRoot = null;
      viteRootCertainty = 'unknown';
      if (resolutionReadiness === 'ready') {
        resolutionReadiness = 'unresolved_dynamic';
      }
      detectionNotes.push('vite.config root is dynamically computed and marked unknown.');
    } else if (activeProfile?.viteCliRoot !== undefined) {
      // CLI positional root overrides vite.config root
      viteRoot = activeProfile.viteCliRoot;
      viteRootCertainty = 'inferred';
    } else if (viteConfig?.root.kind === 'literal' && viteConfig.root.value !== undefined) {
      if (path.isAbsolute(viteConfig.root.value)) {
        viteRoot = path.normalize(viteConfig.root.value);
        viteRootCertainty = 'confirmed';
      } else if (profileCwd) {
        viteRoot = path.resolve(profileCwd, viteConfig.root.value);
        viteRootCertainty = 'inferred';
      } else {
        viteRoot = null;
        viteRootCertainty = 'unknown';
        resolutionReadiness = 'unresolved_dynamic';
      }
    } else {
      viteRoot = profileCwd;
      viteRootCertainty = profileCwd ? 'inferred' : 'unknown';
    }

    // Resolve envDir relative to viteRoot
    if (viteConfig?.envDir.kind === 'disabled') {
      envDir = null;
      envDirCertainty = 'confirmed';
      resolutionReadiness = 'disabled';
      detectionNotes.push('Vite envDir is set to false; .env file loading is disabled.');
    } else if (viteConfig?.envDir.kind === 'dynamic') {
      envDir = null;
      envDirCertainty = 'unknown';
      if (resolutionReadiness === 'ready') {
        resolutionReadiness = 'unresolved_dynamic';
      }
      detectionNotes.push('vite.config envDir is dynamically computed and marked unknown.');
    } else if (viteConfig?.envDir.kind === 'literal' && viteConfig.envDir.value !== undefined) {
      if (path.isAbsolute(viteConfig.envDir.value)) {
        envDir = path.normalize(viteConfig.envDir.value);
        envDirCertainty = 'confirmed';
      } else if (viteRoot) {
        envDir = path.resolve(viteRoot, viteConfig.envDir.value);
        envDirCertainty = viteRootCertainty;
      } else {
        envDir = null;
        envDirCertainty = 'unknown';
        if (resolutionReadiness === 'ready') {
          resolutionReadiness = 'unresolved_dynamic';
        }
      }
    } else {
      envDir = viteRoot;
      envDirCertainty = viteRootCertainty;
      if (envDir === null && resolutionReadiness === 'ready') {
        resolutionReadiness = 'unresolved_dynamic';
      }
    }
  } else {
    viteRoot = null;
    viteRootCertainty = 'unknown';
    if (framework === 'nextjs' && activeProfile?.nextEnvLoader?.projectDir) {
      envDir = activeProfile.nextEnvLoader.projectDir;
      envDirCertainty = activeProfile.nextEnvLoader.certainty;
    } else {
      envDir = packageRoot;
      envDirCertainty = 'confirmed';
    }
  }

  return {
    projectId: packageRoot,
    workspaceRoot,
    packageRoot,
    projectName,
    framework,
    resolutionReadiness,
    viteRoot,
    viteRootCertainty,
    mode,
    modeCertainty,
    suggestedMode,
    selectedRunProfileId,
    runProfiles,
    contextSource,
    detectionNotes,
    envDir,
    envDirCertainty,
    envPrefix,
    nodeEnvFiles: activeProfile?.nodeEnvFiles,
    dotenvConfig: activeProfile?.dotenvConfig,
    nextEnvLoader: activeProfile?.nextEnvLoader,
    nextConfigEnvKeys: nextConfig?.envKeys,
    nextConfigEnvCertainty: nextConfig?.certainty,
    selectedTemplatePath: override?.selectedTemplatePath,
  };
}
