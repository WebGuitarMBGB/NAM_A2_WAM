class AddContributionsVisibilityToProjects < ActiveRecord::Migration[8.1]
  def change
    # Who sees the tracks contributors add: everyone the project is shared
    # with, or only the owner and editors (a teacher and their students).
    add_column :projects, :contributions_visibility, :string, null: false, default: "everyone"
  end
end
