# First and last name are required on every account. Existing accounts get
# them from the old free-form name, or else from their email's local part
# ("gui.besse+x@…" → "Gui" "Besse"); a single word fills both.
#
# add_column with a default and raw DROP COLUMN keep SQLite from rebuilding
# users, which would cascade-delete their rows elsewhere (see bf344fa).
class AddFirstAndLastNameToUsers < ActiveRecord::Migration[8.1]
  def up
    add_column :users, :first_name, :string, null: false, default: ""
    add_column :users, :last_name, :string, null: false, default: ""

    select_rows("SELECT id, name, email FROM users").each do |id, name, email|
      first, last = self.class.split_name(name, email)
      execute "UPDATE users SET first_name = #{quote(first)}, last_name = #{quote(last)} WHERE id = #{Integer(id)}"
    end
  end

  def down
    execute "ALTER TABLE users DROP COLUMN last_name"
    execute "ALTER TABLE users DROP COLUMN first_name"
  end

  def self.split_name(name, email)
    words = name.to_s.squish.split(" ")
    words = email.to_s.split("@").first.to_s.split("+").first.to_s.split(/[._-]+/).reject(&:empty?).map(&:capitalize) if words.empty?
    words = [ "User" ] if words.empty?
    [ words.first, words.size > 1 ? words.drop(1).join(" ") : words.first ].map { |part| part.first(50) }
  end

  private
    def quote(value)
      connection.quote(value)
    end
end
