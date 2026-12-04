// The process-wide cross-turn vision gate. One instance so every answer path
// shares the same "last screen sent" reference, and main can clear it at a
// meeting start (a previous meeting's screen must not suppress the first
// capture of the next one).

import { CrossTurnFrameGate } from './FrameChangeGate';

let gate: CrossTurnFrameGate | null = null;

export function getVisionSendGate(): CrossTurnFrameGate {
  if (!gate) gate = new CrossTurnFrameGate();
  return gate;
}

export function clearVisionSendGate(): void {
  gate?.clear();
}
