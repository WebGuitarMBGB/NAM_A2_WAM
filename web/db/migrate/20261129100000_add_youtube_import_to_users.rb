# Users allowed to import YouTube audio with the local script (granted by hand until the admin exists).
class AddYoutubeImportToUsers < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :youtube_import, :boolean, null: false, default: false
  end
end
