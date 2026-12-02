class AddViewStateToProjectTablatures < ActiveRecord::Migration[8.1]
  def change
    add_column :project_tablatures, :view_state, :json, null: false, default: {}
  end
end
