import { z } from 'zod';
import { workModelSchema } from '@recruit/shared';

/**
 * Candidatura que o DevScout já enviou, para registrar sem duplicar.
 *
 * Schema local ao backend, e não em `packages/shared`, de propósito: só o
 * importador local (`scripts/devscout-import.mjs`) chama este endpoint, a
 * tela nunca o vê, e mexer no pacote compartilhado exigiria `build:shared`
 * para valer. O contrato que cruza os dois apps continua no compartilhado.
 *
 * `appliedAt` aceita fuso (`offset: true`): o arquivo do Sol traz a data do
 * e-mail enviado com o fuso de Brasília (`-03:00`), e o padrão do Zod só
 * aceitaria `Z` — sem isto, toda entrada real seria recusada.
 */
export const devScoutImportSchema = z.strictObject({
  profileId: z.string().min(1),
  company: z
    .string()
    .trim()
    .min(1, 'Informe a empresa')
    .max(120, 'Máximo de 120 caracteres'),
  title: z
    .string()
    .trim()
    .min(1, 'Informe o cargo')
    .max(120, 'Máximo de 120 caracteres'),
  location: z
    .string()
    .trim()
    .max(200, 'Máximo de 200 caracteres')
    .nullable()
    .optional(),
  workModel: workModelSchema.nullable().optional(),
  appliedAt: z.iso.datetime({ offset: true }),
});

export type DevScoutImportInput = z.infer<typeof devScoutImportSchema>;
