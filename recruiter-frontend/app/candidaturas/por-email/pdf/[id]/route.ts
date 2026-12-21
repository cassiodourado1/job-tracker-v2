import { getResumeFileContent } from "@/features/email-application";
import { getSelectedProfile } from "@/features/profile/current-profile";

/**
 * O PDF guardado, para conferir o que iria anexado. Passa pelo servidor do
 * Next porque o navegador nunca fala com a API direto (§2).
 *
 * O perfil vem do cookie, e não da URL: o link só abre arquivo do perfil que
 * está em uso.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const [{ id }, profile] = await Promise.all([params, getSelectedProfile()]);
  const content = profile && (await getResumeFileContent(id, profile.id));

  if (!content) {
    return new Response("PDF não encontrado.", { status: 404 });
  }

  return new Response(content, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
