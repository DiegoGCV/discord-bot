import type { Command } from "../types.js";
import { audioCommands } from "./audio.js";
import { miscCommands } from "./misc.js";

export const commands: Command[] = [...miscCommands, ...audioCommands];
