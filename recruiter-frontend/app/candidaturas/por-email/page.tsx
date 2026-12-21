import {
  EmailSetupPanel,
  getEmailSetup,
  listEmailBatches,
} from "@/features/email-application";
import { getSelectedProfile } from "@/features/profile/current-profile";

export default async function CandidaturasPorEmailPage() {
  const profile = await getSelectedProfile();

  // Sem perfil o gate mostra o modal por cima; não há o que renderizar aqui.
  if (!profile) {
    return null;
  }

  const [setup, batches] = await Promise.all([
    getEmailSetup(profile.id),
    listEmailBatches(profile.id),
  ]);

  return (
    <EmailSetupPanel
      profileId={profile.id}
      profileName={profile.name}
      setup={setup}
      batches={batches}
    />
  );
}
