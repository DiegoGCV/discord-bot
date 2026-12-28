import "dotenv/config";
import { z } from "zod";

const optionalNonEmpty = z.preprocess(
	(value) => (value === "" ? undefined : value),
	z.string().min(1).optional(),
);

const envSchema = z.object({
	DISCORD_TOKEN: z.string().min(1, "DISCORD_TOKEN is required"),
	CLIENT_ID: z.string().min(1, "CLIENT_ID is required"),
	GUILD_ID: optionalNonEmpty,
	GIPHY_API_KEY: optionalNonEmpty,
	NODE_ENV: z
		.enum(["development", "production", "test"])
		.default("development"),
	LOG_LEVEL: z
		.enum(["fatal", "error", "warn", "info", "debug", "trace"])
		.default("info"),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
	console.error(
		`Invalid·environment·variables:\n${z.prettifyError(parsed.error)}`,
	);
	process.exit(1);
}

export const env = parsed.data;
