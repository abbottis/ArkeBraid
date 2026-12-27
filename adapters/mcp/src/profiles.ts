import { ApiClientError } from './client.js';

export const mcpProfileNames = ['core', 'planning', 'full'] as const;

export type McpProfile = (typeof mcpProfileNames)[number];

export const CORE_MCP_TOOLS = [
  'get_me',
  'get_project',
  'get_project_context',
  'get_project_review_policy',
  'list_assigned_tasks',
  'list_ready_tasks',
  'get_task',
  'start_task',
  'release_task',
  'complete_task',
  'save_result',
  'handoff',
  'list_task_progress',
  'list_questions',
  'get_question',
  'list_question_answers',
  'ask_question',
  'answer_question',
  'list_task_links',
  'manage_task_link',
  'list_task_submissions',
  'record_task_submission',
  'get_task_review',
  'list_task_review_history',
  'submit_task_review',
  'list_task_evidence',
  'record_task_evidence',
  'observe_task_evidence',
  'list_task_references',
  'list_project_references',
  'list_decisions',
  'get_decision',
] as const;

export const PLANNING_ONLY_MCP_TOOLS = [
  'search_workspace',
  'list_projects',
  'list_project_tasks',
  'create_task',
  'update_task',
  'complete_grouping_task',
  'delete_task',
  'restore_task',
  'cancel_task',
  'reopen_task',
  'move_task',
  'list_task_dependencies',
  'add_task_dependency',
  'remove_task_dependency',
  'set_task_blocker',
  'clear_task_blocker',
  'withdraw_question',
  'list_question_history',
  'reopen_question',
  'reassign_question',
  'list_project_question_recipients',
  'list_comments',
  'add_comment',
  'list_activity',
  'list_ideas',
  'create_idea',
  'get_idea',
  'update_idea',
  'delete_idea',
  'restore_idea',
  'convert_idea',
  'list_project_labels',
  'manage_project_label',
  'set_task_labels',
  'propose_decision',
  'manage_task_reference',
  'list_recurrence_series',
  'get_recurrence_series',
  'preview_recurrence_series',
  'list_project_templates',
  'get_project_template',
  'list_project_milestones',
  'get_project_milestone',
  'get_task_milestone',
  'list_milestone_tasks',
] as const;

export const FULL_ONLY_MCP_TOOLS = [
  'update_project',
  'transition_project',
  'get_preferences',
  'update_preferences',
  'get_project_view_preferences',
  'update_project_view_preferences',
] as const;

export const MCP_PROFILE_TOOLS: Record<McpProfile, ReadonlySet<string>> = {
  core: new Set(CORE_MCP_TOOLS),
  planning: new Set<string>([...CORE_MCP_TOOLS, ...PLANNING_ONLY_MCP_TOOLS]),
  full: new Set<string>([
    ...CORE_MCP_TOOLS,
    ...PLANNING_ONLY_MCP_TOOLS,
    ...FULL_ONLY_MCP_TOOLS,
  ]),
};

export function readMcpProfile(env: NodeJS.ProcessEnv): McpProfile {
  const value = env.ARKEBRAID_MCP_PROFILE?.trim();
  if (value === undefined || value === '') return 'full';
  if (value === 'core' || value === 'planning' || value === 'full')
    return value;
  throw new ApiClientError('invalid_mcp_profile');
}
