import type { StatsTracker } from './stats-tracker';

export interface NarrationMessage {
  generation: number;
  timestamp: string;
  priority: number;
  text: string;
  eventType?: string;
  sparkline?: string;
}

export type NarrationState = Readonly<Record<string, never>>;

export class NarrationManager {
  private static readonly instance = new NarrationManager();

  private constructor() {}

  static getInstance(): NarrationManager {
    return NarrationManager.instance;
  }

  subscribe(_listener: (state: NarrationState) => void): () => void {
    return () => {};
  }

  getState(): NarrationState {
    return {};
  }
}

export class NarrationEngine {
  constructor(_statsTracker: StatsTracker) {}

  generateNarration(
    generation: number,
    territories: Map<string, number>,
    velocities: Map<string, number>,
    titles: Map<string, string>,
    totalHexes: number,
    availableHexes: number,
    births: number,
    deaths: number
  ): NarrationMessage[] {
    const messages: NarrationMessage[] = [];
    const timestamp = new Date().toISOString();

    if (births > 0 || deaths > 0) {
      messages.push({
        generation,
        timestamp,
        priority: 1,
        text: `Generation ${generation}: ${births} births, ${deaths} deaths`,
        eventType: 'lifecycle',
      });
    }

    return messages;
  }
}
