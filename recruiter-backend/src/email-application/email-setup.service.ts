import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { emailSettingsSchema, STARTER_TEXT } from '@recruit/shared';
import type {
  EmailSettings,
  EmailSetup,
  EmailTemplate,
  EmailTransportMode,
  ResumeFile,
  SaveEmailSettingsInput,
  SaveEmailTemplateInput,
  UploadResumeFileInput,
} from '@recruit/shared';
import type {
  EmailTemplateModel,
  ResumeFileModel,
} from '../generated/prisma/models';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { dailyBalance, lockProfile } from './email-batch.service';
import { sha256 } from './outgoing';
import { pdfProblem } from './pdf-file';

const fileSelect = {
  id: true,
  version: true,
  fileName: true,
  sizeBytes: true,
  sha256: true,
  createdAt: true,
} as const;

/**
 * Remetente, modelos e PDFs de um perfil.
 *
 * Todo acesso por id leva o `profileId` no filtro: id de outro perfil
 * responde 404, igual a id inventado.
 */
@Injectable()
export class EmailSetupService {
  constructor(
    private readonly prisma: PrismaService,
    // Opcional para os specs que montam o serviço à mão; o Nest injeta.
    private readonly config?: ConfigService<Env, true>,
  ) {}

  /**
   * O modo que a fábrica de transporte vai usar, para a tela dizer a verdade
   * antes da confirmação. Espelha `transport/transport-factory.ts`: flag
   * desligada é simulador; flag ligada sem qualquer credencial falha fechada.
   */
  private transportMode(): EmailTransportMode {
    if (!this.config?.get('CANDIDATURA_GMAIL_ENABLED', { infer: true })) {
      return 'simulado';
    }
    const complete = [
      this.config.get('CANDIDATURA_GMAIL_ACCOUNT', { infer: true }),
      this.config.get('GMAIL_CLIENT_ID', { infer: true }),
      this.config.get('GMAIL_CLIENT_SECRET', { infer: true }),
      this.config.get('GMAIL_REFRESH_TOKEN', { infer: true }),
    ].every((value) => typeof value === 'string' && value.length > 0);
    return complete ? 'gmail' : 'gmail_incompleto';
  }

  async setup(profileId: string): Promise<EmailSetup> {
    const [settings, balance, templates, files] = await Promise.all([
      this.prisma.emailApplicationSettings.findUnique({ where: { profileId } }),
      dailyBalance(this.prisma, profileId),
      this.prisma.emailTemplate.findMany({
        where: { profileId },
        orderBy: [{ name: 'asc' }, { createdAt: 'asc' }],
      }),
      this.prisma.resumeFile.findMany({
        where: { profileId },
        orderBy: { version: 'desc' },
        select: fileSelect,
      }),
    ]);

    return {
      settings: settings && emailSettingsSchema.parse(settings),
      balance,
      templates: templates.map(toTemplateDto),
      resumeFiles: files.map(toFileDto),
      transportMode: this.transportMode(),
    };
  }

  /** Salva o remetente e, sem modelo nenhum, já deixa um pronto para usar. */
  async saveSettings({
    profileId,
    ...settings
  }: SaveEmailSettingsInput): Promise<EmailSettings> {
    return this.prisma.$transaction(async (tx) => {
      // Clique duplo não pode criar dois modelos.
      await lockProfile(tx, profileId);

      const row = await tx.emailApplicationSettings.upsert({
        where: { profileId },
        create: { profileId, ...settings },
        update: settings,
      });

      if ((await tx.emailTemplate.count({ where: { profileId } })) === 0) {
        const file = await tx.resumeFile.findFirst({
          where: { profileId },
          orderBy: { version: 'desc' },
          select: { id: true },
        });

        await tx.emailTemplate.create({
          data: {
            profileId,
            name: 'Modelo padrão',
            role: 'Geral',
            language: 'pt',
            ...STARTER_TEXT.pt,
            resumeFileId: file?.id ?? null,
          },
        });
      }

      return emailSettingsSchema.parse(row);
    });
  }

  async createTemplate(input: SaveEmailTemplateInput): Promise<EmailTemplate> {
    await this.assertProfile(input.profileId);
    await this.assertFile(input.profileId, input.resumeFileId);

    return toTemplateDto(
      await this.prisma.emailTemplate.create({ data: input }),
    );
  }

  async updateTemplate(
    id: string,
    { profileId, ...data }: SaveEmailTemplateInput,
  ): Promise<EmailTemplate> {
    await this.findTemplate(id, profileId);
    await this.assertFile(profileId, data.resumeFileId);

    return toTemplateDto(
      await this.prisma.emailTemplate.update({ where: { id }, data }),
    );
  }

  async duplicateTemplate(
    id: string,
    profileId: string,
  ): Promise<EmailTemplate> {
    const { name, role, language, subject, body, resumeFileId } =
      await this.findTemplate(id, profileId);

    return toTemplateDto(
      await this.prisma.emailTemplate.create({
        data: {
          profileId,
          // O corte mantém o nome dentro do limite do contrato.
          name: `Cópia de ${name}`.slice(0, 80),
          role,
          language,
          subject,
          body,
          resumeFileId,
        },
      }),
    );
  }

  /** O que já foi enviado com ele fica: o item guarda o texto, não o modelo. */
  async deleteTemplate(id: string, profileId: string): Promise<void> {
    await this.findTemplate(id, profileId);
    await this.prisma.emailTemplate.delete({ where: { id } });
  }

  /** Arquivo novo é versão nova. Reenviar o mesmo devolve a que já existe. */
  async uploadFile(input: UploadResumeFileInput): Promise<ResumeFile> {
    const { profileId, fileName } = input;
    const content = Buffer.from(input.contentBase64, 'base64');
    const problem = pdfProblem(content);

    if (problem) {
      throw new BadRequestException({ error: 'Bad Request', message: problem });
    }

    const hash = sha256(content);

    return this.prisma.$transaction(async (tx) => {
      // Dois envios ao mesmo tempo disputariam o mesmo número de versão.
      await lockProfile(tx, profileId);

      const same = await tx.resumeFile.findUnique({
        where: { profileId_sha256: { profileId, sha256: hash } },
        select: fileSelect,
      });

      if (same) {
        // O nome é o que a empresa vê no anexo. Trocá-lo na versão gravada
        // mudaria um registro; ignorar o pedido em silêncio enganaria você.
        if (same.fileName !== fileName) {
          throw new ConflictException({
            error: 'Conflict',
            message: `Este PDF já está guardado como "${same.fileName}" (versão ${same.version})`,
          });
        }

        return toFileDto(same);
      }

      const latest = await tx.resumeFile.aggregate({
        where: { profileId },
        _max: { version: true },
      });

      const created = await tx.resumeFile.create({
        data: {
          profileId,
          version: (latest._max.version ?? 0) + 1,
          fileName,
          sha256: hash,
          sizeBytes: content.length,
          content,
        },
        select: fileSelect,
      });

      // O primeiro PDF entra nos modelos que esperavam por um, como o padrão.
      if (created.version === 1) {
        await tx.emailTemplate.updateMany({
          where: { profileId, resumeFileId: null },
          data: { resumeFileId: created.id },
        });
      }

      return toFileDto(created);
    });
  }

  async fileContent(id: string, profileId: string): Promise<Uint8Array> {
    const row = await this.prisma.resumeFile.findFirst({
      where: { id, profileId },
      select: { content: true },
    });

    if (!row) {
      throw notFound('PDF não encontrado');
    }

    return row.content;
  }

  private async findTemplate(
    id: string,
    profileId: string,
  ): Promise<EmailTemplateModel> {
    const row = await this.prisma.emailTemplate.findFirst({
      where: { id, profileId },
    });

    if (!row) {
      throw notFound('Modelo não encontrado');
    }

    return row;
  }

  private async assertProfile(id: string): Promise<void> {
    if ((await this.prisma.profile.count({ where: { id } })) === 0) {
      throw notFound('Perfil não encontrado');
    }
  }

  /** O PDF do modelo tem de ser do mesmo perfil: a chave externa não vê isso. */
  private async assertFile(
    profileId: string,
    id: string | null,
  ): Promise<void> {
    if (
      id !== null &&
      (await this.prisma.resumeFile.count({ where: { id, profileId } })) === 0
    ) {
      throw notFound('PDF não encontrado');
    }
  }
}

function notFound(message: string): NotFoundException {
  return new NotFoundException({ error: 'Not Found', message });
}

function toTemplateDto(row: EmailTemplateModel): EmailTemplate {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    language: row.language,
    subject: row.subject,
    body: row.body,
    resumeFileId: row.resumeFileId,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toFileDto(row: Pick<ResumeFileModel, keyof typeof fileSelect>) {
  return { ...row, createdAt: row.createdAt.toISOString() };
}
