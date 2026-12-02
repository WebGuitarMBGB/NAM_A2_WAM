class CreateProjectTablatures < ActiveRecord::Migration[8.1]
  def change
    create_table :project_tablatures do |t|
      t.references :project, null: false, foreign_key: true, index: { unique: true }
      t.string :file_name, null: false
      t.string :sha256, null: false
      t.string :title, null: false, default: ""
      t.integer :bar_count, null: false, default: 0
      t.json :visible_track_indices, null: false, default: []
      t.json :alignment_json
      t.timestamps
    end
  end
end
