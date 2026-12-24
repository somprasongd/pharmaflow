package db

// SetApp changes the name of the server's account until the returned function is called.
func SetApp(name string) func() {
	old := app
	app = name
	return func() { app = old }
}
