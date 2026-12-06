import * as vscode from 'vscode';
import * as path from 'path';
import { EnvCache } from '../env/envCache';
import { ScannedProjectEntry } from '../env/envScanner';
import { FrameworkId } from '../types';

export async function selectContext(envCache: EnvCache): Promise<void> {
  const projects = await envCache.getProjects();
  if (projects.length === 0) {
    vscode.window.showInformationMessage(
      '.env Contextual Peek: No project directories found in the current workspace.'
    );
    return;
  }

  let selectedProject: ScannedProjectEntry | undefined;
  const activeUri = vscode.window.activeTextEditor?.document.uri;

  if (projects.length === 1) {
    selectedProject = projects[0];
  } else {
    const activeProj = activeUri
      ? await envCache.getProjectForDocument(activeUri.fsPath)
      : undefined;

    const projItems = projects.map((entry) => {
      const relRoot =
        path.relative(entry.context.workspaceRoot, entry.context.packageRoot) || '.';
      const isCurrent = activeProj?.context.projectId === entry.context.projectId;
      return {
        label: `${isCurrent ? '$(check) ' : ''}${entry.context.projectName}`,
        description: relRoot,
        detail: `Current: ${entry.context.framework}${entry.context.mode ? ` (${entry.context.mode})` : ''} · ${entry.context.resolutionReadiness}`,
        entry,
      };
    });

    const pickedProj = await vscode.window.showQuickPick(projItems, {
      placeHolder: 'Select project to configure environment context',
      matchOnDescription: true,
    });
    if (!pickedProj) {
      return;
    }
    selectedProject = pickedProj.entry;
  }

  const ctx = selectedProject.context;

  interface ContextChoice extends vscode.QuickPickItem {
    action: 'profile' | 'manual_framework' | 'assumed_convention' | 'reset';
    profileId?: string;
    framework?: FrameworkId;
  }

  const items: ContextChoice[] = [];

  for (const profile of ctx.runProfiles) {
    const isActive = ctx.selectedRunProfileId === profile.id;
    items.push({
      label: `${isActive ? '$(check) ' : '$(play) '}${profile.label}`,
      description: profile.id.startsWith('candidate:') ? 'Candidate (reachability unverified)' : 'Discovered script / config profile',
      detail:
        profile.uncertaintyReasons.length > 0
          ? profile.uncertaintyReasons.join(' ')
          : `Framework: ${profile.framework}${profile.mode ? ` · mode: ${profile.mode}` : ''}`,
      action: 'profile',
      profileId: profile.id,
    });
  }

  items.push(
    {
      label: '$(tools) Vite (Manual mode)',
      description: 'Select Vite mode manually',
      action: 'manual_framework',
      framework: 'vite',
    },
    {
      label: '$(tools) Next.js (Manual NODE_ENV)',
      description: 'Select development, production, or test',
      action: 'manual_framework',
      framework: 'nextjs',
    },
    {
      label: '$(warning) Conventional dotenv-style (.env.local > .env) [Assumed Convention]',
      description: 'Assumed convention — NOT confirmed runtime behaviour',
      detail: 'Use only if you want .env.local > .env previewed without a statically detected loader.',
      action: 'assumed_convention',
    },
    {
      label: '$(refresh) Reset to Auto-detect',
      description: 'Clear manual context override for this project',
      action: 'reset',
    }
  );

  const pickedChoice = await vscode.window.showQuickPick(items, {
    placeHolder: `Select environment context for ${ctx.projectName}`,
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (!pickedChoice) {
    return;
  }

  if (pickedChoice.action === 'reset') {
    await envCache.setProjectOverride(ctx.packageRoot, null);
    vscode.window.showInformationMessage(
      `.env Contextual Peek: Reset environment context for ${ctx.projectName} to auto-detect.`
    );
    return;
  }

  if (pickedChoice.action === 'assumed_convention') {
    await envCache.setProjectOverride(ctx.packageRoot, { assumedConvention: true });
    vscode.window.showInformationMessage(
      `.env Contextual Peek: Using assumed convention (.env.local > .env) for ${ctx.projectName}.`
    );
    return;
  }

  if (pickedChoice.action === 'profile' && pickedChoice.profileId) {
    await envCache.setProjectOverride(ctx.packageRoot, {
      selectedRunProfileId: pickedChoice.profileId,
    });
    vscode.window.showInformationMessage(
      `.env Contextual Peek: Selected "${pickedChoice.label.replace(/^\$\([^)]+\)\s*/, '')}" for ${ctx.projectName}.`
    );
    return;
  }

  if (pickedChoice.action === 'manual_framework' && pickedChoice.framework) {
    const fw = pickedChoice.framework;
    let mode: string | undefined;

    if (fw === 'nextjs') {
      const pickedMode = await vscode.window.showQuickPick(
        ['development', 'production', 'test'],
        { placeHolder: 'Select Next.js NODE_ENV' }
      );
      if (!pickedMode) return;
      mode = pickedMode;
    } else if (fw === 'vite') {
      const modePick = await vscode.window.showQuickPick(
        ['development', 'production', 'test', 'Custom mode...'],
        { placeHolder: 'Select Vite mode' }
      );
      if (!modePick) return;
      if (modePick === 'Custom mode...') {
        const custom = await vscode.window.showInputBox({
          prompt: 'Enter custom Vite mode name (e.g. staging)',
          validateInput: (val) => (!val.trim() ? 'Mode name cannot be empty' : undefined),
        });
        if (!custom) return;
        mode = custom.trim();
      } else {
        mode = modePick;
      }
    }

    await envCache.setProjectOverride(ctx.packageRoot, {
      framework: fw,
      mode: mode ?? null,
    });
    vscode.window.showInformationMessage(
      `.env Contextual Peek: Set ${ctx.projectName} to ${fw}${mode ? ` (${mode})` : ''}.`
    );
  }
}
