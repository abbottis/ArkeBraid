CREATE TABLE public.project_saved_views (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL,
    principal_id uuid NOT NULL,
    project_id uuid NOT NULL,
    name text NOT NULL,
    lifecycle text,
    assignee text,
    trashed boolean NOT NULL DEFAULT false,
    surface text NOT NULL DEFAULT 'list',
    list_mode text NOT NULL DEFAULT 'tree',
    board_order text NOT NULL DEFAULT 'manual',
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT project_saved_views_name_length
        CHECK (char_length(name) BETWEEN 1 AND 80),
    CONSTRAINT project_saved_views_lifecycle
        CHECK (lifecycle IS NULL OR lifecycle IN ('open', 'in_progress', 'done', 'cancelled')),
    CONSTRAINT project_saved_views_assignee
        CHECK (assignee IS NULL OR assignee IN ('mine', 'unassigned')),
    CONSTRAINT project_saved_views_surface
        CHECK (surface IN ('list', 'board')),
    CONSTRAINT project_saved_views_list_mode
        CHECK (list_mode IN ('tree', 'flat')),
    CONSTRAINT project_saved_views_board_order
        CHECK (board_order IN ('manual', 'priority')),
    CONSTRAINT project_saved_views_version_positive CHECK (version > 0),
    CONSTRAINT project_saved_views_owner
        FOREIGN KEY (workspace_id, principal_id)
        REFERENCES public.memberships(workspace_id, principal_id)
        ON DELETE NO ACTION,
    CONSTRAINT project_saved_views_project
        FOREIGN KEY (workspace_id, project_id)
        REFERENCES public.projects(workspace_id, id)
        ON DELETE NO ACTION
);

CREATE UNIQUE INDEX project_saved_views_owner_name
    ON public.project_saved_views (workspace_id, principal_id, project_id, lower(name));

CREATE INDEX project_saved_views_project_recency
    ON public.project_saved_views (workspace_id, project_id, updated_at DESC);
