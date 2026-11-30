class CreateTrackMixes < ActiveRecord::Migration[8.1]
  def change
    # A member's own mix of a track they cannot edit: each column overrides
    # the track's shared value when set, for that member only.
    create_table :track_mixes do |t|
      t.references :track, null: false, foreign_key: { on_delete: :cascade }
      t.references :user, null: false, foreign_key: { on_delete: :cascade }
      t.integer :volume
      t.integer :pan
      t.boolean :mute
      t.boolean :solo
      t.timestamps
    end
    add_index :track_mixes, [ :user_id, :track_id ], unique: true
  end
end
