import { SectionHeader } from "@darkfactory/ui";

import { PasskeySecuritySection } from "../../../../../components/account/passkey-security-section.tsx";
import { SecurityPageClient } from "../../../../../components/account/security-page-client.tsx";

export default function SecuritySettingsPage() {
  return (
    <div className="space-y-4">
      <SectionHeader title="Security" />
      <SecurityPageClient />
      <PasskeySecuritySection />
    </div>
  );
}
