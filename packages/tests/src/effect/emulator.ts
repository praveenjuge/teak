import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
} from "@teak/scripts/dev/local-stack/config";
import { Context, Effect, Layer, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { TeakStack } from "./stack";
import { eventually, NotYet } from "./waits";

// The local WorkOS emulator (scripts/dev/local-stack), as the specs drive
// it: users made straight through its management API, sessions by
// password, and the codes WorkOS would email, which it records as events.

export const EmulatorUser = Schema.Struct({
  email: Schema.String,
  email_verified: Schema.Boolean,
  id: Schema.String,
});
export type EmulatorUser = typeof EmulatorUser.Type;

const UserList = Schema.Struct({ data: Schema.Array(EmulatorUser) });

const Session = Schema.Struct({ access_token: Schema.String });

/** What WorkOS would email: the address and the code or token it carries. */
export type EmailedEvent =
  | "email_verification.created"
  | "magic_auth.created"
  | "password_reset.created";

const Events = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      data: Schema.StructWithRest(Schema.Struct({ email: Schema.String }), [
        Schema.Record(Schema.String, Schema.Unknown),
      ]),
    })
  ),
});

/** A response's JSON body, decoded by `schema`. */
export const readJson =
  <S extends Schema.Top>(schema: S) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    Effect.flatMap(
      response.json,
      Schema.decodeUnknownEffect(schema as unknown as Schema.Decoder<S["Type"]>)
    );

export interface EmulatorShape {
  readonly createUser: (options: {
    email: string;
    emailVerified: boolean;
    password: string;
  }) => Effect.Effect<EmulatorUser>;
  /** The newest event of this kind for `email`, waiting up to 15 s for it. */
  readonly emailed: (
    event: EmailedEvent,
    email: string
  ) => Effect.Effect<Readonly<Record<string, unknown>> & { email: string }>;
  readonly findUser: (email: string) => Effect.Effect<EmulatorUser | null>;
  readonly resetPassword: (
    email: string,
    password: string
  ) => Effect.Effect<void>;
  /** An AuthKit access token for the account, signed in by password. */
  readonly sessionToken: (
    email: string,
    password: string
  ) => Effect.Effect<string>;
}

/** The emulator's management API. Its failures are defects: specs stop. */
export class Emulator extends Context.Service<Emulator, EmulatorShape>()(
  "@teak/tests/effect/Emulator"
) {
  static readonly layer = Layer.effect(
    Emulator,
    Effect.gen(function* () {
      const { emulatorUrl } = yield* TeakStack;
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequest((request) =>
          request.pipe(
            HttpClientRequest.prependUrl(emulatorUrl),
            HttpClientRequest.bearerToken(EMULATOR_API_KEY)
          )
        ),
        HttpClient.filterStatusOk
      );

      const post = <S extends Schema.Top>(
        path: string,
        body: unknown,
        schema: S
      ) =>
        client
          .execute(
            HttpClientRequest.post(path).pipe(
              HttpClientRequest.bodyJsonUnsafe(body)
            )
          )
          .pipe(Effect.flatMap(readJson(schema)), Effect.orDie);

      const get = <S extends Schema.Top>(path: string, schema: S) =>
        client.get(path).pipe(Effect.flatMap(readJson(schema)), Effect.orDie);

      const createUser = Effect.fn("Emulator.createUser")(function* (options: {
        email: string;
        emailVerified: boolean;
        password: string;
      }) {
        return yield* post(
          "/user_management/users",
          {
            email: options.email,
            email_verified: options.emailVerified,
            first_name: "Teak",
            last_name: "Test",
            password: options.password,
          },
          EmulatorUser
        );
      });

      const findUser = Effect.fn("Emulator.findUser")(function* (
        email: string
      ) {
        const { data } = yield* get(
          `/user_management/users?email=${encodeURIComponent(email)}`,
          UserList
        );
        return data[0] ?? null;
      });

      const sessionToken = Effect.fn("Emulator.sessionToken")(function* (
        email: string,
        password: string
      ) {
        const session = yield* post(
          "/user_management/authenticate",
          {
            client_id: EMULATOR_CLIENT_ID,
            client_secret: EMULATOR_API_KEY,
            email,
            grant_type: "password",
            password,
          },
          Session
        );
        return session.access_token;
      });

      // Newest events come first.
      const emailed = (event: EmailedEvent, email: string) =>
        eventually(
          `${event} for ${email}`,
          get(
            `/events?events[]=${encodeURIComponent(event)}&limit=100`,
            Events
          ).pipe(
            Effect.flatMap(({ data }) => {
              const found = data.find((item) => item.data.email === email);
              return found
                ? Effect.succeed(found.data)
                : Effect.fail(new NotYet({ message: "no such event yet" }));
            })
          )
        );

      const resetPassword = Effect.fn("Emulator.resetPassword")(function* (
        email: string,
        password: string
      ) {
        yield* post(
          "/user_management/password_reset",
          { email },
          Schema.Unknown
        );
        const reset = yield* emailed("password_reset.created", email);
        yield* post(
          "/user_management/password_reset/confirm",
          {
            new_password: password,
            // nosemgrep: codacy.yaml.security.hard-coded-tokens
            token: reset.password_reset_token,
          },
          Schema.Unknown
        );
      });

      return Emulator.of({
        createUser,
        emailed,
        findUser,
        resetPassword,
        sessionToken,
      });
    })
  );
}
