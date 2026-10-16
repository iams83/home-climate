import { createHash } from 'node:crypto';

export const gitCleanStep = {
  id: 'git-clean',
  title: 'Comprobar que Git está limpio',
  description:
    'Comprueba si hay cambios preparados, sin preparar o archivos no versionados. Si Git tiene cambios, la versión del programa que se va a desplegar podría no ser trazable. Confirma si quieres continuar.',
  command: 'git status --porcelain --untracked-files=normal',
  checks: ['Estado Git actual comprobado', 'Continuación confirmada si hay cambios'],
};

export function gitCleanReview(checkout) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        checkout?.branch,
        checkout?.sha,
        checkout?.revision,
        checkout?.dirty,
        checkout?.fingerprint,
        checkout?.statusFingerprint,
      ]),
    )
    .digest('hex');
}

export function needsGitConfirmation(checkout, body = {}) {
  return (
    checkout?.dirty === true &&
    (body.confirmation !== 'confirmed' || body.review !== gitCleanReview(checkout))
  );
}

export const dirtyGitWarning =
  'Git tiene cambios. La versión del programa que se va a desplegar podría no ser trazable. ¿Quieres continuar?';
