export type FillStyle = "solid" | "hachure" | "cross-hatch";
export type StrokeStyle = "solid" | "dashed" | "dotted";
export type Roundness = "sharp" | "round";
export type Arrowhead = "arrow" | "bar" | "dot" | "triangle" | "none";
export type FontFamily = "hand-drawn" | "normal" | "code";
export type TextAlign = "left" | "center" | "right";
export type VerticalAlign = "top" | "middle" | "bottom";

export const TEXT_ROLES = ["title", "subtitle", "note", "caption"] as const;
export const SHAPE_ROLES = ["primary", "secondary", "muted", "success", "warning", "danger", "container"] as const;
export type TextRole = (typeof TEXT_ROLES)[number];
export type ShapeRole = (typeof SHAPE_ROLES)[number];

export interface ShapeStyle {
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: FillStyle;
  strokeWidth?: number;
  strokeStyle?: StrokeStyle;
  roughness?: number;
  roundness?: Roundness;
  opacity?: number;
  startArrowhead?: Arrowhead;
  endArrowhead?: Arrowhead;
}

export interface TextStyle {
  strokeColor?: string;
  fontSize?: number;
  fontFamily?: FontFamily;
  textAlign?: TextAlign;
  verticalAlign?: VerticalAlign;
}

// One flat object per op: shape fields apply to the shape or arrow, text fields to the text or label, role to whichever kind it names.
export type CanvasStyle = ShapeStyle & TextStyle & { role?: TextRole | ShapeRole };

export const FILL_STYLES: FillStyle[] = ["solid", "hachure", "cross-hatch"];
export const STROKE_STYLES: StrokeStyle[] = ["solid", "dashed", "dotted"];
export const ROUNDNESS: Roundness[] = ["sharp", "round"];
export const ARROWHEADS: Arrowhead[] = ["arrow", "bar", "dot", "triangle", "none"];
export const FONT_FAMILIES: FontFamily[] = ["hand-drawn", "normal", "code"];
export const TEXT_ALIGNS: TextAlign[] = ["left", "center", "right"];
export const VERTICAL_ALIGNS: VerticalAlign[] = ["top", "middle", "bottom"];

// Excalidraw font ids: Excalifont, Nunito, Cascadia.
const FONT_ID: Record<FontFamily, number> = { "hand-drawn": 5, normal: 6, code: 3 };
const FONT_NAME = new Map(Object.entries(FONT_ID).map(([k, v]) => [v, k as FontFamily]));

// Colors come from Excalidraw's own palette so its dark theme filter keeps them legible.
const INK = "#1e1e1e", GREY = "#868e96";
export const SHAPE_PRESETS: Record<ShapeRole, ShapeStyle> = {
  primary: { strokeColor: "#1971c2", backgroundColor: "#a5d8ff", fillStyle: "solid" },
  secondary: { strokeColor: INK, backgroundColor: "transparent" },
  muted: { strokeColor: GREY, backgroundColor: "#e9ecef", fillStyle: "solid", strokeWidth: 1 },
  success: { strokeColor: "#2f9e44", backgroundColor: "#b2f2bb", fillStyle: "solid" },
  warning: { strokeColor: "#f08c00", backgroundColor: "#ffec99", fillStyle: "solid" },
  danger: { strokeColor: "#e03131", backgroundColor: "#ffc9c9", fillStyle: "solid" },
  container: { strokeColor: GREY, backgroundColor: "transparent", strokeStyle: "dashed", strokeWidth: 1, roughness: 0, roundness: "round" },
};
export const TEXT_PRESETS: Record<TextRole, TextStyle> = {
  title: { fontSize: 36, fontFamily: "normal" },
  subtitle: { fontSize: 28, fontFamily: "normal", strokeColor: GREY },
  note: { fontSize: 16, fontFamily: "hand-drawn" },
  caption: { fontSize: 14, fontFamily: "normal", strokeColor: GREY },
};

export const isTextRole = (r: unknown): r is TextRole => (TEXT_ROLES as readonly unknown[]).includes(r);
export const isShapeRole = (r: unknown): r is ShapeRole => (SHAPE_ROLES as readonly unknown[]).includes(r);

const SHAPE_KEYS: (keyof ShapeStyle)[] = ["strokeColor", "backgroundColor", "fillStyle", "strokeWidth", "strokeStyle", "roughness", "roundness", "opacity", "startArrowhead", "endArrowhead"];
const TEXT_KEYS: (keyof TextStyle)[] = ["strokeColor", "fontSize", "fontFamily", "textAlign", "verticalAlign"];

const pick = <K extends string>(style: CanvasStyle | undefined, keys: K[]) => {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (style && (style as Record<string, unknown>)[k] !== undefined) out[k] = (style as Record<string, unknown>)[k];
  return out;
};

// Explicit fields win over the role preset, which wins over the batch default.
export function resolveShapeStyle(...layers: (CanvasStyle | undefined)[]): ShapeStyle & { role?: ShapeRole } {
  let out: ShapeStyle & { role?: ShapeRole } = {};
  for (const layer of layers) {
    if (!layer) continue;
    const role = isShapeRole(layer.role) ? layer.role : undefined;
    out = { ...out, ...(role ? { ...SHAPE_PRESETS[role], role } : {}), ...pick(layer, SHAPE_KEYS) };
  }
  return out;
}

export function resolveTextStyle(...layers: (CanvasStyle | undefined)[]): TextStyle & { role?: TextRole } {
  let out: TextStyle & { role?: TextRole } = {};
  for (const layer of layers) {
    if (!layer) continue;
    const role = isTextRole(layer.role) ? layer.role : undefined;
    out = { ...out, ...(role ? { ...TEXT_PRESETS[role], role } : {}), ...pick(layer, TEXT_KEYS) };
  }
  return out;
}

const roundnessOf = (type: string, r: Roundness | undefined) => {
  if (r === "sharp") return null;
  if (r === "round" || r === undefined) return type === "rectangle" ? { type: 3 } : type === "text" || type === "diamond" ? null : { type: 2 };
  return null;
};

export function shapeProps(type: string, style: ShapeStyle & { role?: ShapeRole }): Record<string, unknown> {
  const { role, roundness, startArrowhead, endArrowhead, ...rest } = style;
  const props: Record<string, unknown> = { ...rest };
  if (roundness !== undefined || role === "container") props.roundness = roundnessOf(type, roundness);
  if (type === "arrow" || type === "line") {
    if (startArrowhead !== undefined) props.startArrowhead = startArrowhead === "none" ? null : startArrowhead;
    if (endArrowhead !== undefined) props.endArrowhead = endArrowhead === "none" ? null : endArrowhead;
  }
  if (role) props.customData = { role };
  return props;
}

export function textProps(style: TextStyle & { role?: TextRole }): Record<string, unknown> {
  const { role, fontFamily, ...rest } = style;
  const props: Record<string, unknown> = { ...rest };
  if (fontFamily) props.fontFamily = FONT_ID[fontFamily];
  if (role) props.customData = { role };
  return props;
}

export interface StyledElement {
  type: string;
  customData?: { role?: string } | null;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: string;
  strokeWidth?: number;
  strokeStyle?: string;
  opacity?: number;
  fontSize?: number;
  fontFamily?: number;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
}

// Role when known, else only the tokens that differ from Excalidraw defaults.
export function describeStyle(e: StyledElement): string | undefined {
  const role = e.customData?.role;
  const tokens: string[] = [];
  if (role) tokens.push(String(role));
  if (e.type === "text") {
    if (e.fontSize !== undefined && e.fontSize !== 20) tokens.push(`${e.fontSize}px`);
    const font = e.fontFamily !== undefined ? FONT_NAME.get(e.fontFamily) : undefined;
    if (font && font !== "hand-drawn") tokens.push(font);
    if (e.strokeColor && e.strokeColor !== INK) tokens.push(e.strokeColor);
  } else {
    if (e.strokeColor && e.strokeColor !== INK) tokens.push(`stroke ${e.strokeColor}`);
    if (e.backgroundColor && e.backgroundColor !== "transparent") tokens.push(`fill ${e.backgroundColor}${e.fillStyle && e.fillStyle !== "solid" ? ` ${e.fillStyle}` : ""}`);
    if (e.strokeStyle && e.strokeStyle !== "solid") tokens.push(e.strokeStyle);
    if (e.strokeWidth !== undefined && e.strokeWidth !== 2) tokens.push(`width ${e.strokeWidth}`);
    if (e.opacity !== undefined && e.opacity !== 100) tokens.push(`opacity ${e.opacity}`);
    if ((e.type === "arrow" || e.type === "line") && (e.startArrowhead !== undefined || e.endArrowhead !== undefined)) {
      const heads = `${e.startArrowhead ?? "none"}→${e.endArrowhead ?? "none"}`;
      if (heads !== (e.type === "arrow" ? "none→arrow" : "none→none")) tokens.push(heads);
    }
  }
  return tokens.length ? tokens.join(", ") : undefined;
}
