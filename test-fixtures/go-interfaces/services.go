package services

type Repository interface {
	Get(id int) interface{}
	Save(data interface{}) error
}

type Service interface {
	Process(data interface{}) error
}
