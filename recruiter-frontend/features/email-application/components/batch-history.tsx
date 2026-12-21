import type { EmailBatch } from "@recruit/shared";
import { card } from "@/features/email-application/components/styles";
import {
  blockText,
  progressText,
  stateText,
} from "@/features/email-application/labels";

/**
 * Os lotes que você confirmou, para consultar depois de fechar a revisão.
 * Prévia que não virou envio fica de fora: nada aconteceu com ela.
 */
export function BatchHistory({ batches }: { batches: EmailBatch[] }) {
  const confirmed = batches.filter((batch) => batch.confirmedAt !== null);

  return (
    <section aria-labelledby="historico" className={card}>
      <h2 id="historico" className="text-lg font-semibold">
        Últimos envios
      </h2>
      {confirmed.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Nenhum lote confirmado entre os mais recentes.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {confirmed.map((batch) => (
            <li
              key={batch.id}
              className="rounded-xl border border-zinc-200 p-4 text-sm dark:border-zinc-800"
            >
              <details>
                <summary className="cursor-pointer">
                  <span className="font-medium">
                    {new Date(batch.confirmedAt ?? "").toLocaleString("pt-BR", {
                      timeZone: "America/Sao_Paulo",
                      dateStyle: "short",
                      timeStyle: "short",
                    })}
                  </span>{" "}
                  <span className="text-zinc-500 dark:text-zinc-400">
                    {progressText(batch.items)}
                  </span>
                </summary>
                <ul className="mt-3 flex flex-col gap-2">
                  {batch.items.map((item) => (
                    <li key={item.id} className="flex flex-col break-words">
                      <span>
                        {item.company || item.jobUrl}
                        {item.title && ` · ${item.title}`}: {stateText(item)}
                      </span>
                      {item.recipient && (
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">
                          Para {item.recipient}, assunto “{item.subject}”
                          {item.resume &&
                            `, anexo ${item.resume.fileName} (v${item.resume.version})`}
                        </span>
                      )}
                      {item.failure && (
                        <span className="text-xs text-red-600 dark:text-red-400">
                          {item.failure}
                        </span>
                      )}
                      {item.blocks.map((block) => (
                        <span
                          key={`${block.reason}-${block.detail ?? ""}`}
                          className="text-xs text-amber-700 dark:text-amber-400"
                        >
                          {blockText(block)}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
