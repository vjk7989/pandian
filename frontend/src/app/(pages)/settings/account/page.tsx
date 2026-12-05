"use client";

import { ProfilePhotoSettings } from "@/app/components/settings/ProfilePhotoSettings";
import { useState, useEffect } from "react";
import { GlassCardUI } from "@pandian/ui";
import { FieldLabel } from "@/app/components/ui/form-field";
import { SettingsTextInput } from "@/app/components/settings/SettingsTextInput";
import { useAuth } from "@/app/contexts/AuthContext";
import { useUserProfile } from "@/app/contexts/UserProfileContext";
import { SettingsHeading } from "@/app/components/settings/SettingsHeading";
import { SettingsRow } from "@/app/components/settings/SettingsRow";

/**
 * Settings > Account. Single-user local mode has one account: its name and
 * photo are editable, its address is shown, and there is nothing to sign out
 * of, change the email of, or delete.
 */
export default function SettingsPage() {
  const { user } = useAuth();
  const { profile, updateDisplayName } = useUserProfile();
  const [displayName, setDisplayName] = useState("");
  const [isSavingName, setIsSavingName] = useState(false);
  const [saved, setSaved] = useState(false);

  // Sync a profile that loads after mount, even while the name input is focused.
  // Otherwise an empty blur-autosave could overwrite the stored name.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirrors a profile that loads after mount
    setDisplayName(profile?.displayName ?? "");
  }, [profile?.displayName]);

  const handleSaveDisplayName = async () => {
    const nextName = displayName.trim();
    if (nextName === (profile?.displayName ?? "")) return;
    setIsSavingName(true);
    const success = await updateDisplayName(nextName);
    setIsSavingName(false);

    // A failure is reported once, by the profile context's notice (message,
    // Retry, support); the field shows no second status for it.
    if (success) {
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    }
  };

  if (!user) return null;

  return (
    <div className="space-y-8">
      {/* Profile Settings */}
      <section className="space-y-3">
        <SettingsHeading id="profile">Profile</SettingsHeading>
        <GlassCardUI>
          <SettingsRow layout="stacked">
            <div>
              <div className="flex items-start justify-between gap-3">
                <FieldLabel htmlFor="display-name">Display Name</FieldLabel>
                <span
                  className="text-xs text-gray-400"
                  aria-live="polite"
                >
                  {isSavingName
                    ? "Saving..."
                    : saved
                      ? "Saved"
                      : ""}
                </span>
              </div>
              <SettingsTextInput
                id="display-name"
                type="text"
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  setSaved(false);
                }}
                onBlur={() => void handleSaveDisplayName()}
                placeholder="Enter your name"
              />
            </div>
          </SettingsRow>
          <ProfilePhotoSettings />
        </GlassCardUI>
      </section>

      {/* Email */}
      <section className="space-y-3">
        <SettingsHeading id="email">Email</SettingsHeading>
        <GlassCardUI>
          <SettingsRow layout="stacked">
            <p className="text-base text-gray-500 break-all">{user.email}</p>
          </SettingsRow>
        </GlassCardUI>
      </section>

      {/* Plan */}
      <section className="space-y-3">
        <SettingsHeading id="usage-plan">Usage Plan</SettingsHeading>
        <GlassCardUI>
          <SettingsRow layout="stacked">
            <p className="text-base font-medium text-gray-500 capitalize">
              {profile?.tier || "Free"}
            </p>
          </SettingsRow>
        </GlassCardUI>
      </section>
    </div>
  );
}
