import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";

/**
 * Notes into a shot list. Claude sees the inspo's cuts, the model's
 * reference pictures and what was written about them, and answers with the
 * reel shot by shot: which cut is used as it is, which is made anew and
 * from what, how long each is on screen and what it says on it. On a
 * rework it also sees the version before, and says which shots may stay.
 */
export type ShotSpec = {
  /** "inspo": the original clip as it is. "generate": a new one of the model. */
  source: "inspo" | "generate";
  /** The inspo cut it shows or is modelled on, from 0. */
  cut: number | null;
  seconds: number;
  /** Reference pictures by id, in the order the prompt counts them. */
  refs: string[];
  /** The cut's frame goes in first, as the picture to recreate. */
  useFrame: boolean;
  imagePrompt: string;
  videoPrompt: string;
  /** The inspo's own clip goes in as the movement to follow. */
  followMotion: boolean;
  text: string | null;
  textPosition: "top" | "center" | "bottom";
};

const Shot = z.object({
  source: z.enum(["inspo", "generate"]).describe("inspo: the original clip, untouched. generate: a new clip of the model"),
  cut: z.number().nullable().describe("The inspo cut shown or recreated, by its number (1, 2, …); null for a shot with no counterpart"),
  seconds: z.number().describe("Seconds on screen"),
  refs: z.array(z.string()).describe("Labels of the reference pictures this shot needs (R1, R2, …); empty for an inspo shot"),
  recreate_frame: z.boolean().describe("true: the cut's frame is given to the image model as Image 1, to keep its place, framing and pose"),
  image_prompt: z.string().describe("Prompt for the still; empty for an inspo shot"),
  video_prompt: z.string().describe("Prompt for how the still moves; empty for an inspo shot"),
  follow_motion: z.boolean().describe("true only when the exact movement of the original clip matters, such as a dance or a trick"),
  text: z.string().nullable().describe("On-screen text exactly as it should read, or null"),
  text_position: z.enum(["top", "center", "bottom"]),
  reuse: z
    .object({ shot: z.number(), what: z.enum(["video", "image"]) })
    .nullable()
    .describe("Rework only: take this from shot N of the version before. video: the clip is fine as it is. image: the still is fine, only the movement changes"),
});
const Plan = z.object({
  title: z.string().describe("Three to five words naming the reel"),
  audio: z.enum(["inspo", "generated", "none"]).describe("inspo: the original's sound under the whole reel. generated: the sound of the new clips"),
  shots: z.array(Shot),
});

const SYSTEM = `You plan short vertical reels for an AI-generated model. You get an inspo reel taken apart into numbered cuts (one frame each, with its length), reference pictures with labels, and notes by the person who runs the model. You answer with the reel, shot by shot, ready to be generated and cut without anyone looking in between.

The notes decide. They may speak about single cuts ("Cut 3: she waves") or about the whole reel; they may be German, English or shorthand. What they do not mention stays as in the inspo: same order, same lengths, same actions.

Which source a shot has:
- generate is the rule for every cut a person is in. The person is always replaced by the model; never keep the original person's face or body.
- inspo when the notes say the original is to be used itself, for example a clip that is cut together with a new one of the model. Then the shot shows that cut untouched. Also when a cut shows no person and nothing the notes change.
- A shot may have no counterpart in the inspo when the notes ask for something new; set cut to null.

How a generated shot is made: an image model makes a still from the pictures you pick, then a video model brings that still to life.
- The image prompt counts its pictures: when recreate_frame is true, Image 1 is the inspo frame and the references follow from Image 2 in the order of refs; otherwise the references start at Image 1. Say what each picture is for: "Recreate the place, framing and pose of Image 1. The woman is the one from Image 2: same face, hair and build. The truck is the one from Image 3."
- Every shot she is in needs a reference of her. Every shot her truck is seen in, from outside or from the cab, needs a reference of the truck when there is one.
- Say what she wears every time, the same words in every shot of one outfit. Follow the notes; without any, take the outfit of the inspo.
- The picture should look like a phone photo: natural light, real skin, nothing glossy. No text, no logos, no watermark in it. Text goes in the text field only.
- The video prompt says what moves: what she does, how the camera moves, how it feels, in two or three plain sentences. One action fits a shot of up to three seconds.
- follow_motion gives the video model the original clip to copy the movement from. Leave it false unless the movement itself is the point, and never use it for a cut shorter than two seconds.

Text: put it on exactly the shots the notes name, word for word, in the notes' language and with their emoji. When one text runs through the whole reel, repeat it on every shot. If the notes say nothing about text, use none.

Sound: inspo unless the notes ask for something else. It only fits while the shots keep the inspo's order and lengths.

Everything stays fit for Instagram: she is an adult, dressed, nothing nude or sexual.

On a rework you also get the shots of the version before and what should change. Change only that. A shot that stays gets reuse with what "video" and its old values; a shot whose still is fine but moves wrongly gets "image"; everything else null.`;

export type PlanInput = {
  brief: string;
  cuts: { seconds: number; frame: Buffer }[];
  refs: { id: string; kind: "model" | "truck" | "other"; name: string; image: Buffer }[];
  rework: { feedback: string; title: string | null; audio: string; shots: { spec: ShotSpec; image: Buffer | null }[] } | null;
};
export type PlannedShot = { spec: ShotSpec; reuse: { shot: number; what: "video" | "image" } | null };
export type PlanResult = { title: string; audio: "inspo" | "generated" | "none"; shots: PlannedShot[] };

const MAX_SHOTS = 30;

export async function planReel(input: PlanInput): Promise<PlanResult> {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  const say = (text: string) => content.push({ type: "text", text });
  const show = (b: Buffer) => content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });

  say("THE INSPO, cut by cut:");
  input.cuts.forEach((c, i) => {
    say(`Cut ${i + 1} — ${c.seconds.toFixed(2)} s`);
    show(c.frame);
  });
  say("REFERENCE PICTURES:");
  const what = { model: "the model herself", truck: "her truck", other: "other" } as const;
  input.refs.forEach((r, i) => {
    say(`R${i + 1} — ${what[r.kind]}: ${r.name}`);
    show(r.image);
  });
  say(`NOTES:\n${input.brief || "(none: recreate the inspo with the model)"}`);
  if (input.rework) {
    const label = new Map(input.refs.map((r, i) => [r.id, `R${i + 1}`]));
    say(`THE VERSION BEFORE — title "${input.rework.title ?? ""}", sound ${input.rework.audio}:`);
    input.rework.shots.forEach(({ spec, image }, i) => {
      say(
        `Shot ${i + 1}: ${JSON.stringify({
          source: spec.source,
          cut: spec.cut === null ? null : spec.cut + 1,
          seconds: spec.seconds,
          refs: spec.refs.flatMap((id) => label.get(id) ?? []),
          recreate_frame: spec.useFrame,
          image_prompt: spec.imagePrompt,
          video_prompt: spec.videoPrompt,
          follow_motion: spec.followMotion,
          text: spec.text,
          text_position: spec.textPosition,
        })}`
      );
      if (image) show(image);
    });
    say(`WHAT SHOULD CHANGE:\n${input.rework.feedback}`);
  }
  say("Plan the reel as instructed.");

  const res = await new Anthropic().beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort: "high", format: betaZodOutputFormat(Plan) },
    system: SYSTEM,
    messages: [{ role: "user", content }],
  });
  if (res.stop_reason === "refusal") throw new Error("Claude declined to plan this reel");
  if (!res.parsed_output) throw new Error(`no plan in the answer (stop: ${res.stop_reason})`);
  return checkPlan(res.parsed_output, input);
}

/** The answer against what is really there: numbers into range, labels into ids. */
export function checkPlan(plan: z.infer<typeof Plan>, input: Pick<PlanInput, "cuts" | "refs" | "rework">): PlanResult {
  if (!plan.shots.length) throw new Error("the plan has no shots");
  if (plan.shots.length > MAX_SHOTS) throw new Error(`the plan has ${plan.shots.length} shots, ${MAX_SHOTS} is the most`);
  const before = input.rework?.shots ?? [];
  const shots = plan.shots.map((s, i): PlannedShot => {
    const at = `shot ${i + 1}`;
    const cut = s.cut === null ? null : Math.round(s.cut) - 1;
    const of = cut === null ? null : input.cuts[cut];
    if (of === undefined) throw new Error(`${at} names cut ${s.cut}, which is not there`);
    const refs = s.refs.map((l) => {
      const r = input.refs[Number(/^R(\d+)$/i.exec(l.trim())?.[1] ?? 0) - 1];
      if (!r) throw new Error(`${at} names reference ${l}, which is not there`);
      return r.id;
    });
    if (s.source === "inspo" && !of) throw new Error(`${at} is to show the inspo but names no cut`);
    if (s.source === "generate" && (!refs.length || !s.image_prompt.trim() || !s.video_prompt.trim())) {
      throw new Error(`${at} is to be generated but has no reference or prompt`);
    }
    // An original clip cannot run longer than it is.
    const longest = s.source === "inspo" ? of!.seconds : 30;
    const seconds = Math.min(longest, Math.max(0.2, s.seconds));
    const old = s.reuse ? before[s.reuse.shot - 1] : undefined;
    return {
      spec: {
        source: s.source,
        cut,
        seconds,
        refs: s.source === "inspo" ? [] : refs.slice(0, 9),
        useFrame: s.source === "generate" && s.recreate_frame && !!of,
        imagePrompt: s.image_prompt.trim(),
        videoPrompt: s.video_prompt.trim(),
        // The video model takes a movement of two to fifteen seconds.
        followMotion: s.source === "generate" && s.follow_motion && !!of && of.seconds >= 2 && of.seconds <= 15,
        text: s.text?.trim() || null,
        textPosition: s.text_position,
      },
      // A clip made shorter than it is now needed cannot be taken over.
      reuse:
        s.reuse && s.source === "generate" && old?.spec.source === "generate"
          ? { shot: s.reuse.shot - 1, what: s.reuse.what === "video" && Math.max(2, Math.ceil(old.spec.seconds)) < seconds ? "image" : s.reuse.what }
          : null,
    };
  });
  return { title: plan.title.trim().slice(0, 80), audio: plan.audio, shots };
}
