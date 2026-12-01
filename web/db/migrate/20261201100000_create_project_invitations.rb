class CreateProjectInvitations < ActiveRecord::Migration[8.1]
  def change
    # A share waiting for an account: the owner invited an email that has no
    # account yet. It becomes a project_shares row when that account is created.
    create_table :project_invitations do |t|
      t.references :project, null: false, foreign_key: { on_delete: :cascade }
      t.string :email, null: false
      t.string :role, null: false, default: "viewer"
      t.timestamps
    end
    add_index :project_invitations, [ :project_id, :email ], unique: true
    add_index :project_invitations, :email
  end
end
