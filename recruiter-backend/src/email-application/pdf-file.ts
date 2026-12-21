import { MAX_RESUME_FILE_BYTES } from '@recruit/shared';

/**
 * Confere que os bytes são um PDF inteiro. Devolve o problema, ou `null`.
 *
 * Não abre o arquivo: basta barrar o engano comum (um .docx renomeado, um
 * download cortado). O fim é procurado no último KB porque alguns geradores
 * escrevem alguma coisa depois do `%%EOF`.
 */
export function pdfProblem(content: Buffer): string | null {
  if (content.length > MAX_RESUME_FILE_BYTES) {
    return 'O PDF passa de 5 MB';
  }

  if (content.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return 'O arquivo não é um PDF';
  }

  return content.subarray(-1024).includes('%%EOF')
    ? null
    : 'O PDF está incompleto';
}
