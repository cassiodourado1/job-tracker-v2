import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  emailAdjustmentsSchema,
  emailSettingsSchema,
  emptyLinks,
  profileLinksSchema,
} from '@recruit/shared';
import type {
  ConfirmEmailBatchInput,
  EmailAdjustments,
  EmailBatch,
  EmailBlock,
  EmailSettings,
  PreviewEmailBatchInput,
  PreviewTemplateInput,
  TemplatePreview,
} from '@recruit/shared';
import { sameJobKey } from '../job/discovery/grouping';
import { canonicalJobUrl } from '../job/discovery/canonical-url';
import { PrismaService } from '../prisma/prisma.service';
import { composeContent } from './compose-content';
import type { SenderProfile } from './compose-content';
import { EmailAdSource } from './email-ad.source';
import type { EmailAd } from './email-ad.source';
import { EmailBatchService } from './email-batch.service';
import { revisionOf } from './item-draft';
import type { ItemDraft } from './item-draft';
import { sha256 } from './outgoing';
import { pdfProblem } from './pdf-file';
import { SentHistoryService } from './sent-history.service';

interface Selection {
  jobUrl: string;
  templateId: string;
  adjustments: EmailAdjustments;
}

interface CheckedPdf {
  fileName: string;
  sha256: string;
  problem: string | null;
}

/**
 * Monta o que você vai revisar, e monta de novo na hora de confirmar para
 * conferir que ainda é a mesma coisa.
 */
@Injectable()
export class EmailPreviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly batches: EmailBatchService,
    private readonly ads: EmailAdSource,
    private readonly history: SentHistoryService,
  ) {}

  async preview(input: PreviewEmailBatchInput): Promise<EmailBatch> {
    const selections = input.items.map((item) => {
      const jobUrl = canonicalJobUrl(item.jobUrl);

      if (!jobUrl) {
        throw new BadRequestException({
          error: 'Bad Request',
          message: 'Um dos links não identifica uma vaga',
        });
      }

      return { ...item, jobUrl };
    });

    // Dois links da mesma vaga viram um só na forma canônica.
    if (new Set(selections.map((s) => s.jobUrl)).size !== selections.length) {
      throw new BadRequestException({
        error: 'Bad Request',
        message: 'A mesma vaga foi marcada duas vezes',
      });
    }

    return this.batches.createPreview(
      input.profileId,
      await this.buildDrafts(input.profileId, selections),
    );
  }

  /**
   * Confere e põe na fila. Modelo, PDF, remetente, anúncio ou histórico
   * diferente do que foi revisado derruba a aprovação: a mensagem que sai é
   * sempre uma que você viu.
   *
   * Rota: `POST /application-batches/:id/confirm`, que dispara o envio depois.
   */
  async confirm(
    batchId: string,
    input: ConfirmEmailBatchInput,
  ): Promise<EmailBatch> {
    const stored = await this.prisma.emailBatch.findFirst({
      where: { id: batchId, profileId: input.profileId },
      select: {
        status: true,
        revision: true,
        items: {
          orderBy: { position: 'asc' },
          select: { jobUrl: true, templateId: true, adjustments: true },
        },
      },
    });

    // Lote inexistente ou já confirmado: quem responde é o `confirm` do lote,
    // que sabe reconhecer o clique repetido.
    if (stored?.status === 'previa') {
      const selections = stored.items.flatMap((item) =>
        item.templateId
          ? [
              {
                jobUrl: item.jobUrl,
                templateId: item.templateId,
                adjustments: emailAdjustmentsSchema.parse(item.adjustments),
              },
            ]
          : [],
      );
      // Modelo apagado depois da prévia deixa o item sem `templateId`.
      const current =
        selections.length === stored.items.length
          ? revisionOf(
              input.profileId,
              await this.buildDrafts(input.profileId, selections),
            )
          : null;

      if (current !== stored.revision) {
        throw new ConflictException({
          error: 'Conflict',
          message: 'O conteúdo mudou desde a revisão. Revise de novo.',
        });
      }
    }

    return this.batches.confirm(batchId, input);
  }

  /** O modelo com uma vaga de exemplo. Não grava nada. */
  async previewTemplate(input: PreviewTemplateInput): Promise<TemplatePreview> {
    const { profile, settings } = await this.loadSender(input.profileId);
    const pdfs = await this.loadPdfs(input.profileId, [input.resumeFileId]);
    const content = composeContent({
      job: { title: input.role, company: 'Empresa Exemplo' },
      subject: input.subject,
      body: input.body,
      settings,
      profile,
      requiredSubject: null,
      subjectAdjusted: false,
    });
    const pdf = pdfs.get(input.resumeFileId ?? '');

    return {
      from: settings && `${settings.senderName} <${settings.senderAddress}>`,
      subject: content.subject,
      body: content.body,
      resumeFileName: pdf?.fileName ?? null,
      blocks: [...content.blocks, ...pdfBlocks(pdf)],
    };
  }

  private async buildDrafts(
    profileId: string,
    selections: readonly Selection[],
  ): Promise<ItemDraft[]> {
    const { profile, settings } = await this.loadSender(profileId);
    const templates = new Map(
      (
        await this.prisma.emailTemplate.findMany({
          // O perfil no filtro: modelo de outro perfil é modelo inexistente.
          where: { profileId, id: { in: selections.map((s) => s.templateId) } },
        })
      ).map((template) => [template.id, template]),
    );
    const chosen = selections.map((selection) => {
      const template = templates.get(selection.templateId);

      if (!template) {
        throw new NotFoundException({
          error: 'Not Found',
          message: 'Modelo não encontrado',
        });
      }

      return {
        ...selection,
        template,
        resumeFileId:
          selection.adjustments.resumeFileId ?? template.resumeFileId,
      };
    });
    const [pdfs, history] = await Promise.all([
      this.loadPdfs(
        profileId,
        chosen.map((item) => item.resumeFileId),
      ),
      this.history.load(profileId),
    ]);
    const drafts: ItemDraft[] = [];
    const seenKeys = new Set<string>();

    // Um anúncio por vez: reler página é acesso a site de terceiro, e o §5
    // pede ritmo humano.
    for (const { jobUrl, template, adjustments, resumeFileId } of chosen) {
      const ad = await this.ads.find(jobUrl);
      const pdf = pdfs.get(resumeFileId ?? '');
      const item = {
        jobUrl,
        templateId: template.id,
        adjustments,
        senderName: settings?.senderName ?? null,
        senderAddress: settings?.senderAddress ?? null,
        resumeFileId: pdf ? resumeFileId : null,
        resumeSha256: pdf?.sha256 ?? null,
      };

      if (!ad) {
        drafts.push({
          ...item,
          company: '',
          title: '',
          evidence: null,
          recipient: null,
          subject: null,
          body: null,
          blocks: [{ reason: 'anuncio_indisponivel', detail: null }],
        });
        continue;
      }

      const content = composeContent({
        job: ad,
        subject: adjustments.subject ?? template.subject,
        body: adjustments.body ?? template.body,
        settings,
        profile,
        requiredSubject: ad.evidence?.requiredSubject ?? null,
        subjectAdjusted: adjustments.subject !== undefined,
      });
      const accept = adjustments.acceptSimilar ?? false;
      const key = sameJobKey(ad);
      const duplicate =
        history.blockFor({ jobUrl, ...ad }, accept) ??
        // Duas posições iguais no mesmo lote: a segunda pede conferência.
        (seenKeys.has(key) && !accept
          ? ({ reason: 'possivel_duplicada', detail: null } as const)
          : null);
      seenKeys.add(key);

      drafts.push({
        ...item,
        company: ad.company,
        title: ad.title,
        evidence: ad.evidence,
        recipient: ad.evidence?.address ?? null,
        subject: content.subject,
        body: content.body,
        blocks: [
          ...adBlocks(ad),
          ...content.blocks,
          ...pdfBlocks(pdf),
          ...(duplicate ? [duplicate] : []),
        ],
      });
    }

    return drafts;
  }

  private async loadSender(
    profileId: string,
  ): Promise<{ profile: SenderProfile; settings: EmailSettings | null }> {
    const row = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: { email: true, phone: true, links: true, emailSettings: true },
    });

    if (!row) {
      throw new NotFoundException({
        error: 'Not Found',
        message: 'Perfil não encontrado',
      });
    }

    const links = profileLinksSchema.safeParse(row.links);

    return {
      profile: {
        email: row.email,
        phone: row.phone,
        links: links.success ? links.data : emptyLinks,
      },
      settings: row.emailSettings
        ? emailSettingsSchema.parse(row.emailSettings)
        : null,
    };
  }

  /** Lê cada PDF uma vez, conferindo os bytes contra a impressão digital. */
  private async loadPdfs(
    profileId: string,
    ids: readonly (string | null)[],
  ): Promise<Map<string, CheckedPdf>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];

    if (wanted.length === 0) {
      return new Map();
    }

    const rows = await this.prisma.resumeFile.findMany({
      where: { profileId, id: { in: wanted } },
    });

    return new Map(
      rows.map((row) => [
        row.id,
        {
          fileName: row.fileName,
          sha256: row.sha256,
          problem:
            sha256(row.content) === row.sha256
              ? pdfProblem(Buffer.from(row.content))
              : 'O arquivo guardado foi alterado',
        },
      ]),
    );
  }
}

function adBlocks(ad: EmailAd): EmailBlock[] {
  // Sem evidência e sem motivo não pode virar "pronto" por esquecimento.
  return !ad.evidence && ad.blocks.length === 0
    ? [{ reason: 'sem_instrucao', detail: null }]
    : ad.blocks;
}

function pdfBlocks(pdf: CheckedPdf | undefined): EmailBlock[] {
  if (!pdf) {
    return [{ reason: 'pdf_ausente', detail: null }];
  }

  return pdf.problem ? [{ reason: 'pdf_invalido', detail: pdf.problem }] : [];
}
