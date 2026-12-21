// What: Drizzle repositories for user profiles, addresses, and preferences.
// Used by: packages/db/src/server/repositories.ts.
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import {
  type Address,
  type AddressType,
  addresses,
  APPEARANCE_THEMES,
  type AppearanceTheme,
  DENSITIES,
  type Density,
  FONT_SIZES,
  type FontSize,
  RADII,
  type Radius,
  type Profile,
  type ProfileVisibility,
  profiles,
  type UserPreferences,
  userPreferences,
} from "../schema/index.ts";
import { required } from "./required.ts";
import {
  DatabasePersistenceError,
  InvalidRepositoryInputError,
  OptimisticConcurrencyError,
  type RepositoryDependencies,
  requireNonBlank,
} from "./repository-errors.ts";
import {
  type DatabaseExecutor,
  type Transaction,
  withTransaction,
} from "./client.ts";
import {
  resolveDependencies,
  nextOptimisticVersion,
  mapConflict,
} from "./repositories-shared.ts";

const MAX_ADDRESSES_PER_USER = 20;

export type UpsertProfileInput = Readonly<{
  userId: string;
  firstName: string | null;
  lastName: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  phone: string | null;
  businessName: string | null;
  jobTitle: string | null;
  biography: string | null;
  timezone: string;
  locale: string;
  dateOfBirth: string | null;
}>;

export type OptimisticProfileInput = UpsertProfileInput &
  Readonly<{ expectedUpdatedAt: Date | null }>;

export type ProfileRepository = Readonly<{
  findByUserId: (userId: string) => Promise<Profile | null>;
  upsert: (input: UpsertProfileInput) => Promise<Profile>;
  updateOptimistic: (input: OptimisticProfileInput) => Promise<Profile>;
}>;

export const createProfileRepository = (
  database: DatabaseExecutor,
  dependencies: RepositoryDependencies = {}
): ProfileRepository => {
  const { now } = resolveDependencies(dependencies);

  return {
    findByUserId: async (userId) => {
      const [profile] = await database
        .select()
        .from(profiles)
        .where(eq(profiles.userId, userId))
        .limit(1);
      return profile ?? null;
    },

    upsert: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireNonBlank(input.timezone, "timezone");
      requireNonBlank(input.locale, "locale");
      const updatedAt = now();
      const [profile] = await database
        .insert(profiles)
        .values(input)
        .onConflictDoUpdate({
          target: profiles.userId,
          set: {
            firstName: input.firstName,
            lastName: input.lastName,
            displayName: input.displayName,
            avatarUrl: input.avatarUrl,
            phone: input.phone,
            businessName: input.businessName,
            jobTitle: input.jobTitle,
            biography: input.biography,
            timezone: input.timezone,
            locale: input.locale,
            dateOfBirth: input.dateOfBirth,
            updatedAt,
          },
        })
        .returning();
      return required(profile, "profile row");
    },

    updateOptimistic: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireNonBlank(input.timezone, "timezone");
      requireNonBlank(input.locale, "locale");
      const updatedAt =
        input.expectedUpdatedAt === null
          ? now()
          : nextOptimisticVersion(now(), input.expectedUpdatedAt);
      const values = {
        userId: input.userId,
        firstName: input.firstName,
        lastName: input.lastName,
        displayName: input.displayName,
        avatarUrl: input.avatarUrl,
        phone: input.phone,
        businessName: input.businessName,
        jobTitle: input.jobTitle,
        biography: input.biography,
        timezone: input.timezone,
        locale: input.locale,
        dateOfBirth: input.dateOfBirth,
        updatedAt,
      };
      const [profile] =
        input.expectedUpdatedAt === null
          ? await database
              .insert(profiles)
              .values(values)
              .onConflictDoNothing()
              .returning()
          : await database
              .update(profiles)
              .set(values)
              .where(
                and(
                  eq(profiles.userId, input.userId),
                  sql`date_trunc('milliseconds', ${profiles.updatedAt}) = ${input.expectedUpdatedAt}`
                )
              )
              .returning();
      if (profile === undefined) {
        throw new OptimisticConcurrencyError("profile");
      }
      return profile;
    },
  };
};

export type CreateAddressInput = Readonly<{
  id?: string;
  userId: string;
  type: AddressType;
  line1: string;
  line2?: string | null;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  isPrimary?: boolean;
}>;

export type UpdateAddressInput = Readonly<{
  id: string;
  userId: string;
  type?: AddressType;
  line1?: string;
  line2?: string | null;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
  isPrimary?: boolean;
}>;

export type OptimisticAddressUpdateInput = UpdateAddressInput &
  Readonly<{ expectedUpdatedAt: Date }>;

export type OptimisticAddressIdInput = Readonly<{
  id: string;
  userId: string;
  expectedUpdatedAt: Date;
}>;

export type AddressRepository = Readonly<{
  listByUserId: (userId: string) => Promise<Address[]>;
  findByIdForUser: (id: string, userId: string) => Promise<Address | null>;
  create: (input: CreateAddressInput) => Promise<Address>;
  update: (input: UpdateAddressInput) => Promise<Address | null>;
  updateOptimistic: (
    input: OptimisticAddressUpdateInput
  ) => Promise<Address | null>;
  remove: (id: string, userId: string) => Promise<boolean>;
  removeOptimistic: (input: OptimisticAddressIdInput) => Promise<boolean>;
  setPrimary: (id: string, userId: string) => Promise<Address | null>;
  setPrimaryOptimistic: (
    input: OptimisticAddressIdInput
  ) => Promise<Address | null>;
}>;

const findAddress = async (
  database: DatabaseExecutor,
  id: string,
  userId: string
): Promise<Address | null> => {
  const [address] = await database
    .select()
    .from(addresses)
    .where(and(eq(addresses.id, id), eq(addresses.userId, userId)))
    .limit(1);
  return address ?? null;
};

const lockAddressOwner = async (
  transaction: Transaction,
  userId: string
): Promise<void> => {
  await transaction.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 0))`
  );
};

const nextPrimaryMutationVersion = async (
  transaction: Transaction,
  userId: string,
  candidate: Date,
  targetVersion?: Date
): Promise<Date> => {
  const [primary] = await transaction
    .select({ updatedAt: addresses.updatedAt })
    .from(addresses)
    .where(and(eq(addresses.userId, userId), eq(addresses.isPrimary, true)))
    .limit(1);
  const priorMilliseconds = Math.max(
    targetVersion?.getTime() ?? Number.NEGATIVE_INFINITY,
    primary?.updatedAt.getTime() ?? Number.NEGATIVE_INFINITY
  );
  return Number.isFinite(priorMilliseconds)
    ? nextOptimisticVersion(candidate, new Date(priorMilliseconds))
    : candidate;
};

const clearPrimaryAddress = async (
  transaction: Transaction,
  userId: string,
  updatedAt: Date,
  excludedId?: string
): Promise<void> => {
  await transaction
    .update(addresses)
    .set({ isPrimary: false, updatedAt })
    .where(
      excludedId === undefined
        ? and(eq(addresses.userId, userId), eq(addresses.isPrimary, true))
        : and(
            eq(addresses.userId, userId),
            eq(addresses.isPrimary, true),
            ne(addresses.id, excludedId)
          )
    );
};

export const createAddressRepository = (
  database: DatabaseExecutor,
  dependencies: RepositoryDependencies = {}
): AddressRepository => {
  const { generateId, now } = resolveDependencies(dependencies);

  return {
    listByUserId: async (userId) => {
      return await database
        .select()
        .from(addresses)
        .where(eq(addresses.userId, userId))
        .orderBy(
          desc(addresses.isPrimary),
          asc(addresses.createdAt),
          asc(addresses.id)
        )
        .limit(MAX_ADDRESSES_PER_USER);
    },

    findByIdForUser: async (id, userId) => {
      return await findAddress(database, id, userId);
    },

    create: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireNonBlank(input.line1, "line1");
      if (input.country.length !== 2) {
        throw new InvalidRepositoryInputError(
          "country must be a two-letter code"
        );
      }

      try {
        return await withTransaction(database, async (transaction) => {
          await lockAddressOwner(transaction, input.userId);
          const [addressCount] = await transaction
            .select({ value: sql<number>`count(*)::int` })
            .from(addresses)
            .where(eq(addresses.userId, input.userId));
          if ((addressCount?.value ?? 0) >= MAX_ADDRESSES_PER_USER) {
            throw new InvalidRepositoryInputError("address limit reached");
          }
          const timestamp = input.isPrimary
            ? await nextPrimaryMutationVersion(transaction, input.userId, now())
            : now();
          if (input.isPrimary) {
            await clearPrimaryAddress(transaction, input.userId, timestamp);
          }

          const [address] = await transaction
            .insert(addresses)
            .values({
              id: input.id ?? generateId(),
              userId: input.userId,
              type: input.type,
              line1: input.line1,
              line2: input.line2 ?? null,
              city: input.city,
              region: input.region,
              postalCode: input.postalCode,
              country: input.country.toUpperCase(),
              isPrimary: input.isPrimary ?? false,
              createdAt: timestamp,
              updatedAt: timestamp,
            })
            .returning();
          return required(address, "address row");
        });
      } catch (error) {
        return mapConflict(error, "address");
      }
    },

    update: async (input) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.userId, "userId");
      if (input.line1 !== undefined) requireNonBlank(input.line1, "line1");
      if (input.country !== undefined && input.country.length !== 2) {
        throw new InvalidRepositoryInputError(
          "country must be a two-letter code"
        );
      }

      try {
        return await withTransaction(database, async (transaction) => {
          await lockAddressOwner(transaction, input.userId);
          const existing = await findAddress(
            transaction,
            input.id,
            input.userId
          );
          if (!existing) return null;

          const updatedAt =
            input.isPrimary === true
              ? await nextPrimaryMutationVersion(
                  transaction,
                  input.userId,
                  now(),
                  existing.updatedAt
                )
              : now();
          if (input.isPrimary === true) {
            await clearPrimaryAddress(
              transaction,
              input.userId,
              updatedAt,
              input.id
            );
          }

          const [address] = await transaction
            .update(addresses)
            .set({
              ...(input.type === undefined ? {} : { type: input.type }),
              ...(input.line1 === undefined ? {} : { line1: input.line1 }),
              ...(input.line2 === undefined ? {} : { line2: input.line2 }),
              ...(input.city === undefined ? {} : { city: input.city }),
              ...(input.region === undefined ? {} : { region: input.region }),
              ...(input.postalCode === undefined
                ? {}
                : { postalCode: input.postalCode }),
              ...(input.country === undefined
                ? {}
                : { country: input.country.toUpperCase() }),
              ...(input.isPrimary === undefined
                ? {}
                : { isPrimary: input.isPrimary }),
              updatedAt,
            })
            .where(
              and(
                eq(addresses.id, input.id),
                eq(addresses.userId, input.userId)
              )
            )
            .returning();
          return address ?? null;
        });
      } catch (error) {
        return mapConflict(error, "address");
      }
    },

    updateOptimistic: async (input) => {
      requireNonBlank(input.id, "id");
      requireNonBlank(input.userId, "userId");
      if (input.line1 !== undefined) requireNonBlank(input.line1, "line1");
      if (input.country !== undefined && input.country.length !== 2) {
        throw new InvalidRepositoryInputError(
          "country must be a two-letter code"
        );
      }

      const values = {
        ...(input.type === undefined ? {} : { type: input.type }),
        ...(input.line1 === undefined ? {} : { line1: input.line1 }),
        ...(input.line2 === undefined ? {} : { line2: input.line2 }),
        ...(input.city === undefined ? {} : { city: input.city }),
        ...(input.region === undefined ? {} : { region: input.region }),
        ...(input.postalCode === undefined
          ? {}
          : { postalCode: input.postalCode }),
        ...(input.country === undefined
          ? {}
          : { country: input.country.toUpperCase() }),
        ...(input.isPrimary === undefined
          ? {}
          : { isPrimary: input.isPrimary }),
      };

      try {
        if (input.isPrimary === true) {
          return await withTransaction(database, async (transaction) => {
            await lockAddressOwner(transaction, input.userId);
            const existing = await findAddress(
              transaction,
              input.id,
              input.userId
            );
            if (existing === null) return null;
            if (
              existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
            ) {
              throw new OptimisticConcurrencyError("address");
            }

            const updatedAt = await nextPrimaryMutationVersion(
              transaction,
              input.userId,
              now(),
              existing.updatedAt
            );
            await clearPrimaryAddress(
              transaction,
              input.userId,
              updatedAt,
              input.id
            );
            const [address] = await transaction
              .update(addresses)
              .set({ ...values, updatedAt })
              .where(
                and(
                  eq(addresses.id, input.id),
                  eq(addresses.userId, input.userId),
                  sql`date_trunc('milliseconds', ${addresses.updatedAt}) = ${input.expectedUpdatedAt}`
                )
              )
              .returning();
            if (address === undefined) {
              throw new OptimisticConcurrencyError("address");
            }
            return address;
          });
        }

        const [address] = await database
          .update(addresses)
          .set({
            ...values,
            updatedAt: nextOptimisticVersion(now(), input.expectedUpdatedAt),
          })
          .where(
            and(
              eq(addresses.id, input.id),
              eq(addresses.userId, input.userId),
              sql`date_trunc('milliseconds', ${addresses.updatedAt}) = ${input.expectedUpdatedAt}`
            )
          )
          .returning();
        if (address !== undefined) return address;
        if ((await findAddress(database, input.id, input.userId)) === null) {
          return null;
        }
        throw new OptimisticConcurrencyError("address");
      } catch (error) {
        return mapConflict(error, "address");
      }
    },

    remove: async (id, userId) => {
      const removed = await database
        .delete(addresses)
        .where(and(eq(addresses.id, id), eq(addresses.userId, userId)))
        .returning({ id: addresses.id });
      return removed.length > 0;
    },

    removeOptimistic: async (input) => {
      const removed = await database
        .delete(addresses)
        .where(
          and(
            eq(addresses.id, input.id),
            eq(addresses.userId, input.userId),
            sql`date_trunc('milliseconds', ${addresses.updatedAt}) = ${input.expectedUpdatedAt}`
          )
        )
        .returning({ id: addresses.id });
      if (removed.length > 0) return true;
      if ((await findAddress(database, input.id, input.userId)) === null)
        return false;
      throw new OptimisticConcurrencyError("address");
    },

    setPrimary: async (id, userId) => {
      try {
        return await withTransaction(database, async (transaction) => {
          await lockAddressOwner(transaction, userId);
          const existing = await findAddress(transaction, id, userId);
          if (!existing) return null;
          const updatedAt = await nextPrimaryMutationVersion(
            transaction,
            userId,
            now(),
            existing.updatedAt
          );
          await clearPrimaryAddress(transaction, userId, updatedAt, id);
          const [address] = await transaction
            .update(addresses)
            .set({ isPrimary: true, updatedAt })
            .where(and(eq(addresses.id, id), eq(addresses.userId, userId)))
            .returning();
          return address ?? null;
        });
      } catch (error) {
        return mapConflict(error, "address");
      }
    },

    setPrimaryOptimistic: async (input) => {
      return await withTransaction(database, async (transaction) => {
        await lockAddressOwner(transaction, input.userId);
        const existing = await findAddress(transaction, input.id, input.userId);
        if (existing === null) return null;
        if (
          existing.updatedAt.getTime() !== input.expectedUpdatedAt.getTime()
        ) {
          throw new OptimisticConcurrencyError("address");
        }
        const updatedAt = await nextPrimaryMutationVersion(
          transaction,
          input.userId,
          now(),
          existing.updatedAt
        );
        await clearPrimaryAddress(
          transaction,
          input.userId,
          updatedAt,
          input.id
        );
        const [address] = await transaction
          .update(addresses)
          .set({ isPrimary: true, updatedAt })
          .where(
            and(
              eq(addresses.id, input.id),
              eq(addresses.userId, input.userId),
              sql`date_trunc('milliseconds', ${addresses.updatedAt}) = ${input.expectedUpdatedAt}`
            )
          )
          .returning();
        if (address === undefined) {
          throw new OptimisticConcurrencyError("address");
        }
        return address;
      });
    },
  };
};

export type UpsertUserPreferencesInput = Readonly<{
  userId: string;
  theme: AppearanceTheme;
  fontSize: FontSize;
  density: Density;
  radius: Radius;
  emailNotifications: boolean;
  productUpdates: boolean;
  analyticsConsent: boolean;
  personalizationConsent: boolean;
  profileVisibility: ProfileVisibility;
}>;

export type OptimisticUserPreferencesInput = Readonly<{
  userId: string;
  emailNotifications: boolean;
  productUpdates: boolean;
  analyticsConsent: boolean;
  personalizationConsent: boolean;
  profileVisibility: ProfileVisibility;
  expectedUpdatedAt: Date | null;
}>;

export type UpsertUserThemeInput = Readonly<{
  userId: string;
  theme: AppearanceTheme;
  fontSize: FontSize;
  density: Density;
  radius: Radius;
  expectedUpdatedAt: Date | null;
}>;

export type UserThemePreference = Readonly<
  Pick<
    UserPreferences,
    "theme" | "fontSize" | "density" | "radius" | "updatedAt"
  >
>;

export type UserPreferencesRepository = Readonly<{
  findByUserId: (userId: string) => Promise<UserPreferences | null>;
  findThemeByUserId: (userId: string) => Promise<UserThemePreference | null>;
  upsertTheme: (input: UpsertUserThemeInput) => Promise<UserThemePreference>;
  upsert: (input: UpsertUserPreferencesInput) => Promise<UserPreferences>;
  updateOptimistic: (
    input: OptimisticUserPreferencesInput
  ) => Promise<UserPreferences>;
}>;

const requireCanonical = (
  values: readonly string[],
  value: string,
  field: string
): void => {
  if (!values.includes(value)) {
    throw new InvalidRepositoryInputError(`${field} must be canonical`);
  }
};

export const createUserPreferencesRepository = (
  database: DatabaseExecutor,
  dependencies: RepositoryDependencies = {}
): UserPreferencesRepository => {
  const { now } = resolveDependencies(dependencies);

  return {
    findThemeByUserId: async (userId) => {
      requireNonBlank(userId, "userId");
      try {
        const [preference] = await database
          .select({
            theme: userPreferences.theme,
            fontSize: userPreferences.fontSize,
            density: userPreferences.density,
            radius: userPreferences.radius,
            updatedAt: userPreferences.updatedAt,
          })
          .from(userPreferences)
          .where(eq(userPreferences.userId, userId))
          .limit(1);
        return preference ?? null;
      } catch {
        throw new DatabasePersistenceError("theme preference query");
      }
    },

    findByUserId: async (userId) => {
      const [preferences] = await database
        .select()
        .from(userPreferences)
        .where(eq(userPreferences.userId, userId))
        .limit(1);
      return preferences ?? null;
    },

    upsertTheme: async (input) => {
      requireNonBlank(input.userId, "userId");
      requireCanonical(APPEARANCE_THEMES, input.theme, "theme");
      requireCanonical(FONT_SIZES, input.fontSize, "fontSize");
      requireCanonical(DENSITIES, input.density, "density");
      requireCanonical(RADII, input.radius, "radius");

      try {
        const updatedAt =
          input.expectedUpdatedAt === null
            ? now()
            : nextOptimisticVersion(now(), input.expectedUpdatedAt);
        const [preference] =
          input.expectedUpdatedAt === null
            ? await database
                .insert(userPreferences)
                .values({
                  userId: input.userId,
                  theme: input.theme,
                  fontSize: input.fontSize,
                  density: input.density,
                  radius: input.radius,
                  updatedAt,
                })
                .onConflictDoNothing()
                .returning({
                  theme: userPreferences.theme,
                  fontSize: userPreferences.fontSize,
                  density: userPreferences.density,
                  radius: userPreferences.radius,
                  updatedAt: userPreferences.updatedAt,
                })
            : await database
                .update(userPreferences)
                .set({
                  theme: input.theme,
                  fontSize: input.fontSize,
                  density: input.density,
                  radius: input.radius,
                  updatedAt,
                })
                .where(
                  and(
                    eq(userPreferences.userId, input.userId),
                    sql`date_trunc('milliseconds', ${userPreferences.updatedAt}) = ${input.expectedUpdatedAt}`
                  )
                )
                .returning({
                  theme: userPreferences.theme,
                  fontSize: userPreferences.fontSize,
                  density: userPreferences.density,
                  radius: userPreferences.radius,
                  updatedAt: userPreferences.updatedAt,
                });
        if (preference === undefined) {
          throw new OptimisticConcurrencyError("theme preference");
        }
        return preference;
      } catch (error) {
        if (
          error instanceof InvalidRepositoryInputError ||
          error instanceof OptimisticConcurrencyError
        ) {
          throw error;
        }
        throw new DatabasePersistenceError("theme preference upsert");
      }
    },

    upsert: async (input) => {
      requireNonBlank(input.userId, "userId");
      const [preferences] = await database
        .insert(userPreferences)
        .values(input)
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            theme: input.theme,
            fontSize: input.fontSize,
            density: input.density,
            radius: input.radius,
            emailNotifications: input.emailNotifications,
            productUpdates: input.productUpdates,
            analyticsConsent: input.analyticsConsent,
            personalizationConsent: input.personalizationConsent,
            profileVisibility: input.profileVisibility,
            updatedAt: now(),
          },
        })
        .returning();
      return required(preferences, "preferences row");
    },

    updateOptimistic: async (input) => {
      requireNonBlank(input.userId, "userId");
      const updatedAt =
        input.expectedUpdatedAt === null
          ? now()
          : nextOptimisticVersion(now(), input.expectedUpdatedAt);
      const values = {
        emailNotifications: input.emailNotifications,
        productUpdates: input.productUpdates,
        analyticsConsent: input.analyticsConsent,
        personalizationConsent: input.personalizationConsent,
        profileVisibility: input.profileVisibility,
        updatedAt,
      };
      const [preferences] =
        input.expectedUpdatedAt === null
          ? await database
              .insert(userPreferences)
              .values({ userId: input.userId, ...values })
              .onConflictDoNothing()
              .returning()
          : await database
              .update(userPreferences)
              .set(values)
              .where(
                and(
                  eq(userPreferences.userId, input.userId),
                  sql`date_trunc('milliseconds', ${userPreferences.updatedAt}) = ${input.expectedUpdatedAt}`
                )
              )
              .returning();
      if (preferences === undefined) {
        throw new OptimisticConcurrencyError("user preferences");
      }
      return preferences;
    },
  };
};
