import { z } from 'zod';

export const WorkflowStepSchema = z.object({
  id: z.string().min(1),
  toolId: z.string().min(1),
  label: z.string().min(1).optional(),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

export const WorkflowRecipeSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(400).default(''),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  steps: z.array(WorkflowStepSchema).min(1).max(20),
});
export type WorkflowRecipe = z.infer<typeof WorkflowRecipeSchema>;

export function parseWorkflowRecipeJson(rawJson: string): WorkflowRecipe {
  const parsed: unknown = JSON.parse(rawJson);
  return WorkflowRecipeSchema.parse(parsed);
}

export function serializeWorkflowRecipe(recipe: WorkflowRecipe): string {
  const validated = WorkflowRecipeSchema.parse(recipe);
  return JSON.stringify(validated, null, 2);
}
