export interface VideoCaptions {
  auto: boolean;
  language: string;
  text: string;
}

export type CaptionMissReason =
  | "blocked"
  | "no_captions"
  | "parse_error"
  | "unreachable";

export type CaptionOutcome =
  | { captions: VideoCaptions }
  | { reason: CaptionMissReason };
