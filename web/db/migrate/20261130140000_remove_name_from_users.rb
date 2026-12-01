# First and last name replace the free-form name.
#
# Not `change` + remove_column: on SQLite it rebuilds users, and inside the
# migration transaction PRAGMA foreign_keys = OFF is ignored, so dropping the
# old table cascade-deletes sessions, projects, tracks… (see bf344fa). Raw
# DROP COLUMN alters the table in place; add_column does not rebuild either.
class RemoveNameFromUsers < ActiveRecord::Migration[8.1]
  def up
    execute "ALTER TABLE users DROP COLUMN name"
  end

  def down
    add_column :users, :name, :string
  end
end
