import { glob } from "astro/loaders";
import { defineCollection, z } from "astro:content";

const blog = defineCollection({
	loader: glob({ base: "./src/content/blog", pattern: "**/*.{md,mdx}" }),
	schema: z.object({
		title: z.string(),
		description: z.string().optional(),
		date: z.coerce.date(),
		updatedDate: z.coerce.date().optional(),
		header: z.string().optional(),
		priority: z.number().default(0),
		tags: z.array(z.string()).default([]),
		categories: z.array(z.string()).default([]),
		draft: z.boolean().default(false),
		encrypted: z.boolean().default(false),
		series: z.object({
			name: z.string().optional(),
			description: z.string().optional(),
			order: z.number().default(0),

			slug: z.string(),
		}).optional(),
	}),
});

export const collections = { blog };
