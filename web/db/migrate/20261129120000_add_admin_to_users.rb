# Admins see the Admin entry in the rack and manage users at /admin.
# The first admin is granted here; the others from /admin.
class AddAdminToUsers < ActiveRecord::Migration[8.1]
  FIRST_ADMIN = "gui.besse@gmail.com"

  def up
    add_column :users, :admin, :boolean, default: false, null: false
    execute "UPDATE users SET admin = 1 WHERE email = #{connection.quote(FIRST_ADMIN)}"
  end

  # Native DROP COLUMN: remove_column would rebuild users (see the
  # create_separations migration about rebuilds and foreign keys).
  def down
    execute "ALTER TABLE users DROP COLUMN admin"
  end
end
