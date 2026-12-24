/** Every ceiling the public server enforces, in one place. */

export const LIMITS = {
  /** HTTP request body. */
  bodyBytes: 512 * 1024,
  /** Elements one call may draw. */
  elementsPerCall: 200,
  /** Elements one call may change. */
  editsPerCall: 200,
  /** IDs one call may delete, restore or look up. */
  idsPerCall: 1_000,
  diagramNodes: 60,
  diagramEdges: 120,
  diagramGroups: 20,
  /** Scene coordinates stay within ± this. */
  coordinate: 100_000,
  size: 20_000,
  pointsPerElement: 500,
  pointsPerCall: 5_000,
  textChars: 2_000,
  labelChars: 500,
  textCharsPerCall: 40_000,
  /** Existing scenes larger than this are refused rather than half-handled. */
  sceneBytes: 8 * 1024 * 1024,
  sceneElements: 5_000,
  /** Elements one read returns before asking to narrow down. */
  readElements: 300,
} as const;
