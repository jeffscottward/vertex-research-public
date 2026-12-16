"use client";

import type {
  PreferencesOutput,
  PreferencesUpdateInput,
} from "@darkfactory/api";
import { Button, Label } from "@darkfactory/ui";
import { useForm } from "@tanstack/react-form";

import { DarkSelect, DarkSwitch } from "../portal/wave4-controls.tsx";
import {
  type AccountFeedback,
  AccountFeedbackMessage,
} from "./account-feedback.tsx";

const visibilityOptions = [
  { label: "Private", value: "private" },
  { label: "Members", value: "members" },
  { label: "Public", value: "public" },
] as const;

const preferenceToggles = [
  {
    description: "Account alerts and critical system digests",
    label: "Email notifications",
    name: "emailNotifications",
  },
  {
    description: "Release notes and workflow improvements",
    label: "Product updates",
    name: "productUpdates",
  },
  {
    description: "Anonymous usage metrics for UI diagnostics",
    label: "Analytics consent",
    name: "analyticsConsent",
  },
  {
    description: "Tailored workspace layout defaults",
    label: "Personalization consent",
    name: "personalizationConsent",
  },
] as const;

const preferencesDefaults = (preferences: PreferencesOutput) => ({
  analyticsConsent: preferences.analyticsConsent,
  emailNotifications: preferences.emailNotifications,
  personalizationConsent: preferences.personalizationConsent,
  productUpdates: preferences.productUpdates,
  profileVisibility: preferences.profileVisibility,
});

export const changedPreferencesInput = (
  initial: PreferencesOutput,
  current: ReturnType<typeof preferencesDefaults>
): PreferencesUpdateInput => {
  const patch: Record<string, unknown> = {
    expectedUpdatedAt: initial.updatedAt,
  };
  for (const field of Object.keys(current) as (keyof typeof current)[]) {
    if (current[field] !== initial[field]) patch[field] = current[field];
  }
  return patch as PreferencesUpdateInput;
};

export interface PreferencesFormProps {
  readonly feedback?: AccountFeedback | null | undefined;
  readonly initialPreferences: PreferencesOutput;
  readonly onSave: (
    input: PreferencesUpdateInput
  ) => Promise<unknown> | unknown;
}

export const PreferencesForm = ({
  feedback,
  initialPreferences,
  onSave,
}: PreferencesFormProps) => {
  const form = useForm({
    defaultValues: preferencesDefaults(initialPreferences),
    onSubmit: async ({ value }) => {
      return await onSave(changedPreferencesInput(initialPreferences, value));
    },
  });

  return (
    <form
      className="max-w-2xl space-y-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        return void form.handleSubmit();
      }}
    >
      <AccountFeedbackMessage feedback={feedback} />
      <fieldset className="space-y-3">
        <legend className="font-heading font-semibold text-base text-foreground">
          Notifications and consent
        </legend>
        <div className="divide-y divide-border rounded-xl border border-border bg-card px-4">
          {preferenceToggles.map((definition) => (
            <form.Field key={definition.name} name={definition.name}>
              {(field) => (
                <DarkSwitch
                  checked={field.state.value}
                  description={definition.description}
                  id={definition.name}
                  label={definition.label}
                  name={definition.name}
                  onBlur={field.handleBlur}
                  onCheckedChange={(checked) => field.handleChange(checked)}
                />
              )}
            </form.Field>
          ))}
        </div>
      </fieldset>

      <form.Field name="profileVisibility">
        {(field) => (
          <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-0.5">
              <Label htmlFor="profileVisibility" id="profileVisibility-label">
                Profile visibility
              </Label>
              <p className="text-muted-foreground text-xs">
                Control who can view your workspace profile details.
              </p>
            </div>
            <DarkSelect
              ariaLabelledBy="profileVisibility-label"
              className="w-full sm:w-48"
              id="profileVisibility"
              name="profileVisibility"
              onBlur={field.handleBlur}
              onChange={(value) => field.handleChange(value)}
              options={visibilityOptions}
              value={field.state.value}
            />
          </div>
        )}
      </form.Field>

      <form.Subscribe
        selector={(state) =>
          [state.canSubmit, state.isDirty, state.isSubmitting] as const
        }
      >
        {([canSubmit, isDirty, isSubmitting]) => (
          <Button
            disabled={!(canSubmit && isDirty) || isSubmitting}
            loading={isSubmitting}
            loadingLabel="Saving preferences"
            type="submit"
          >
            Save preferences
          </Button>
        )}
      </form.Subscribe>
    </form>
  );
};
