import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import {
  previewTemplateSchema,
  profileScopeSchema,
  saveEmailSettingsSchema,
  saveEmailTemplateSchema,
  uploadResumeFileSchema,
} from '@recruit/shared';
import type {
  EmailSettings,
  EmailSetup,
  EmailTemplate,
  PreviewTemplateInput,
  ProfileScope,
  ResumeFile,
  SaveEmailSettingsInput,
  SaveEmailTemplateInput,
  TemplatePreview,
  UploadResumeFileInput,
} from '@recruit/shared';
import { ProfileExistsPipe } from '../common/pipes/profile-exists.pipe';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { EmailPreviewService } from './email-preview.service';
import { EmailSetupService } from './email-setup.service';

@Controller('email-application')
export class EmailSetupController {
  constructor(
    private readonly setupService: EmailSetupService,
    private readonly previewService: EmailPreviewService,
  ) {}

  @Get('setup')
  setup(
    @Query('profileId', ProfileExistsPipe) profileId: string,
  ): Promise<EmailSetup> {
    return this.setupService.setup(profileId);
  }

  @Put('settings')
  saveSettings(
    @Body(new ZodValidationPipe(saveEmailSettingsSchema))
    input: SaveEmailSettingsInput,
  ): Promise<EmailSettings> {
    return this.setupService.saveSettings(input);
  }

  @Post('templates')
  createTemplate(
    @Body(new ZodValidationPipe(saveEmailTemplateSchema))
    input: SaveEmailTemplateInput,
  ): Promise<EmailTemplate> {
    return this.setupService.createTemplate(input);
  }

  /** O modelo preenchido com uma vaga de exemplo. Não grava. */
  @Post('templates/preview')
  @HttpCode(HttpStatus.OK)
  previewTemplate(
    @Body(new ZodValidationPipe(previewTemplateSchema))
    input: PreviewTemplateInput,
  ): Promise<TemplatePreview> {
    return this.previewService.previewTemplate(input);
  }

  @Patch('templates/:id')
  updateTemplate(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(saveEmailTemplateSchema))
    input: SaveEmailTemplateInput,
  ): Promise<EmailTemplate> {
    return this.setupService.updateTemplate(id, input);
  }

  @Post('templates/:id/duplicate')
  duplicateTemplate(
    @Param('id') id: string,
    @Body(new ZodValidationPipe(profileScopeSchema)) scope: ProfileScope,
  ): Promise<EmailTemplate> {
    return this.setupService.duplicateTemplate(id, scope.profileId);
  }

  @Delete('templates/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteTemplate(
    @Param('id') id: string,
    @Query('profileId', ProfileExistsPipe) profileId: string,
  ): Promise<void> {
    return this.setupService.deleteTemplate(id, profileId);
  }

  @Post('resume-files')
  uploadFile(
    @Body(new ZodValidationPipe(uploadResumeFileSchema))
    input: UploadResumeFileInput,
  ): Promise<ResumeFile> {
    return this.setupService.uploadFile(input);
  }

  /** Os bytes exatos que iriam no anexo. */
  @Get('resume-files/:id/content')
  async fileContent(
    @Param('id') id: string,
    @Query('profileId', ProfileExistsPipe) profileId: string,
  ): Promise<StreamableFile> {
    return new StreamableFile(
      await this.setupService.fileContent(id, profileId),
      { type: 'application/pdf' },
    );
  }
}
