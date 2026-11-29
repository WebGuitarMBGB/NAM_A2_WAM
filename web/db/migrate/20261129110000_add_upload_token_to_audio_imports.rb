# YouTube audio now comes from the user's Mac (public/youtube-import.sh): the
# script uploads it with a single-use token. Imports the server was still
# downloading can no longer finish.
class AddUploadTokenToAudioImports < ActiveRecord::Migration[8.1]
  def up
    add_column :audio_imports, :upload_token, :string
    add_index :audio_imports, :upload_token, unique: true
    execute "UPDATE audio_imports SET state = 'error', message = 'Import interrupted; start again' WHERE state IN ('queued', 'metadata', 'downloading', 'converting')"
  end

  def down
    remove_index :audio_imports, :upload_token
    remove_column :audio_imports, :upload_token
  end
end
