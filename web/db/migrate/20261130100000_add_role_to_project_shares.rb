class AddRoleToProjectShares < ActiveRecord::Migration[8.1]
  def change
    # viewer listens, contributor adds and edits their own tracks, editor
    # edits every track. Existing shares were read-only: they stay viewers.
    add_column :project_shares, :role, :string, null: false, default: "viewer"
  end
end
