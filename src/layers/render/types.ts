/** One theme a cell is rendered in: how the project switches it (WEB_TOPS.md section 9) and the scheme. */
export interface CellTheme {
  readonly mechanism: "attribute" | "class" | "media";
  readonly name: string;
  readonly scheme: string;
}

/** One cell of the render matrix: a route at a width, with or without reduced motion, in a scheme. */
export interface Cell {
  readonly route: string;
  readonly width: number;
  readonly height: number;
  readonly reducedMotion: boolean;
  readonly theme?: CellTheme;
}

/** The settle rule section 7 pins, written into the driver's request so both sides run the same numbers. */
export interface SettleSettings {
  /** How long the network must have been quiet, in ms. */
  readonly quietMs: number;
  /** How many consecutive equal layout samples count as stable. */
  readonly stableSamples: number;
  /** How far apart the samples are taken, in ms. */
  readonly sampleMs: number;
  /** How long a render may take before it is unsettled. */
  readonly timeoutMs: number;
}

/** What the driver reports about one cell: the server's status, whether its two renders agree, and why not. */
export interface CellAnswer {
  readonly status: number;
  readonly agreed: boolean;
  readonly reason?: string;
}
