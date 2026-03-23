package alerts

import "encore.dev/storage/sqldb"

var alertdb = sqldb.NewDatabase("alerts", sqldb.DatabaseConfig{
	Migrations: "./migrations",
})
